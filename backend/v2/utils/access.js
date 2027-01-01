const NodeCache = require("node-cache");

// Cache for IP geolocation data (1 hour TTL)
// This prevents excessive API calls and improves performance
// SECURITY: maxKeys prevents DoS attacks via cache flooding (VUL-004 fix)
const ipCache = new NodeCache({
  stdTTL: 3600,      // 1 hour time-to-live
  maxKeys: 10000,    // Maximum 10,000 IPs cached (prevents memory exhaustion)
  checkperiod: 600,  // Check for expired keys every 10 minutes
});

// One ipquery.io lookup per IP feeds country, VPN and datacenter detection.
// Failures are cached for 5 minutes so a degraded API isn't hammered.
const inflight = new Map();

const lookupIp = async (ip) => {
  const cacheKey = `ipinfo:${ip}`;
  const cached = ipCache.get(cacheKey);
  if (cached !== undefined) return cached;

  // Concurrent hits from the same IP (e.g. a burst across links) share one request
  if (inflight.has(ip)) return inflight.get(ip);

  const request = (async () => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000); // 2s timeout
      const r = await fetch(`https://api.ipquery.io/${ip}`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!r.ok) throw new Error(`API returned ${r.status}`);

      const data = await r.json();
      const info = {
        country: data.location?.country_code || "UNKNOWN",
        isVPN: !!(data.risk?.is_vpn || data.risk?.is_tor || data.risk?.is_proxy),
        isDatacenter: !!data.risk?.is_datacenter,
      };
      ipCache.set(cacheKey, info);
      return info;
    } catch (error) {
      // SECURITY: Use proper logger instead of console.error (VUL-008 fix)
      const { sanitizeIp } = require('./logSanitizer');
      const logger = require('./logger');
      logger.error('IP lookup API error', {
        ip: sanitizeIp(ip),
        error: error.message,
        api: 'ipquery.io',
      });
      const fallback = { country: "UNKNOWN", isVPN: false, isDatacenter: false };
      ipCache.set(cacheKey, fallback, 300); // 5 min cache for errors
      return fallback;
    } finally {
      inflight.delete(ip);
    }
  })();

  inflight.set(ip, request);
  return request;
};

const defineCountry = async (ip) => (await lookupIp(ip)).country;
const defineIsVPN = async (ip) => (await lookupIp(ip)).isVPN;
const defineIsDatacenter = async (ip) => (await lookupIp(ip)).isDatacenter;

module.exports = {
  defineCountry,
  defineIsVPN,
  defineIsDatacenter,
};
