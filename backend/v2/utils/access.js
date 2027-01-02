// What is known about each IP, the oldest first. When it is full the oldest one
// leaves, so there is always room for whoever is visiting now.
const MAX_IPS = 10000;
const KEEP_MS = 60 * 60 * 1000;
const KEEP_FAILURE_MS = 5 * 60 * 1000;
const known = new Map();

const remember = (ip, info, keepMs) => {
  known.delete(ip);
  if (known.size >= MAX_IPS) known.delete(known.keys().next().value);
  known.set(ip, { info, until: Date.now() + keepMs });
  return info;
};

// One ipquery.io lookup per IP feeds country, VPN and datacenter detection.
// Failures are cached for 5 minutes so a degraded API isn't hammered.
const inflight = new Map();

const lookupIp = async (ip) => {
  const last = known.get(ip);
  if (last && Date.now() < last.until) return last.info;

  // Concurrent hits from the same IP (e.g. a burst across links) share one request
  if (inflight.has(ip)) return inflight.get(ip);

  const request = (async () => {
    try {
      const r = await fetch(`https://api.ipquery.io/${ip}`, {
        signal: AbortSignal.timeout(2000), // for the whole answer: the visitor is waiting
      });

      if (!r.ok) throw new Error(`API returned ${r.status}`);

      const data = await r.json();
      const info = {
        country: data.location?.country_code || "UNKNOWN",
        isVPN: !!(data.risk?.is_vpn || data.risk?.is_tor || data.risk?.is_proxy),
        isDatacenter: !!data.risk?.is_datacenter,
      };
      return remember(ip, info, KEEP_MS);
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
      return remember(ip, fallback, KEEP_FAILURE_MS);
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
