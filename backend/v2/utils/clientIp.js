/**
 * The address of the visitor. This is the only place that reads it from the
 * request: everything else (limits, visits, rules, logs) asks here.
 *
 * Ways in:
 * - Our own domains: visitor -> Cloudflare -> Caddy -> backend. Caddy passes on
 *   the address of the Cloudflare server and Cloudflare sends the visitor's in
 *   CF-Connecting-IP.
 * - Custom domains: visitor -> Caddy -> backend, and Caddy passes on the visitor's
 *   address. Or through Cloudflare too, like ours: CF-Connecting-IP is used if the
 *   domain is verified, and only for visits (customDomains.js).
 * - Development: straight to the backend.
 */

const net = require("net");
const proxyaddr = require("proxy-addr");
const config = require("../config/environment");
const logger = require("./logger");

const isTrustedProxy = proxyaddr.compile(config.security.trustedProxies);
const isLoopback = proxyaddr.compile("loopback");
const isCloudflare = (ip) => isTrustedProxy(ip) && !isLoopback(ip);

/** A Host header always written the same way: "API.linkkk.dev.:443" is "api.linkkk.dev:443". */
const tidyHostName = (host) => String(host || "").toLowerCase().replace(/\.(?=(:\d+)?$)/, "");

const hostName = (req) => tidyHostName(req.headers?.host).replace(/:\d+$/, "");

// Something that arrives from Cloudflare with a name that isn't ours nor a verified
// custom domain: for example, a site of ours missing in the configuration. There the
// address we see is the one of Cloudflare, and nothing else tells it.
const NOTE_EVERY = 60 * 60 * 1000;
const MAX_NAMES = 100;
const notedAt = new Map();

const noteUnknownHost = (host) => {
  const isName = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && !net.isIP(host);
  const name = isName ? host : "(not a name)";
  const now = Date.now();
  if (now - notedAt.get(name) < NOTE_EVERY) return;

  // Anyone can make up names, so there is a limit to how many are noted
  if (notedAt.size >= MAX_NAMES) {
    for (const [noted, at] of notedAt) if (now - at >= NOTE_EVERY) notedAt.delete(noted);
    if (notedAt.size >= MAX_NAMES) return;
  }
  notedAt.set(name, now);
  logger.warn("Visit through Cloudflare to a name that is not ours", { type: "NETWORK", host: name });
};

/** The first `count` groups of an IPv6, written always the same way. */
const ipv6Prefix = (ip, count) => {
  const groups = (part) => (part ? part.split(":") : []);
  const [head, tail] = ip.split("%")[0].split("::").map(groups);
  if (tail) {
    // "::" stands for the missing groups; an embedded IPv4 takes the place of two
    const written = [...head, ...tail].reduce((n, group) => n + (group.includes(".") ? 2 : 1), 0);
    head.push(...Array(8 - written).fill("0"), ...tail);
  }
  return head
    .slice(0, count)
    .map((group) => parseInt(group, 16).toString(16))
    .join(":");
};

/** An IPv4 written inside an IPv6 (::ffff:a.b.c.d) as plain IPv4. */
const normalize = (ip) => {
  if (!net.isIPv6(ip)) return ip;
  if (ip === "::1") return "127.0.0.1";
  if (ipv6Prefix(ip, 6) !== "0:0:0:0:0:ffff") return ip;

  const last = ip.slice(ip.lastIndexOf(":") + 1);
  if (net.isIPv4(last)) return last;
  const [high, low] = ip.split(":").slice(-2).map((group) => parseInt(group || "0", 16));
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
};

/** Whether who connects is Cloudflare: Caddy says it, not the visitor. */
const cameThroughCloudflare = (req) => net.isIP(req.ip || "") > 0 && isCloudflare(req.ip);

const getClientIp = (req) => {
  // Express works it out from the proxies we trust: the last address that isn't
  // one of them, or the Cloudflare server when that is all there is
  const known = req.ip || "";
  if (!net.isIP(known)) return "";

  if (cameThroughCloudflare(req)) {
    const host = hostName(req);
    if (config.security.ownHosts.includes(host) || req.onActiveDomain === true) {
      const reported = (req.headers["cf-connecting-ip"] || "").trim();
      // Nobody visits from this machine through Cloudflare
      if (net.isIP(reported) && !isLoopback(reported)) return normalize(reported);
    } else {
      noteUnknownHost(host);
    }
  }

  return normalize(known);
};

/**
 * What counts as the same visitor for the limits. An IPv6 connection gets a
 * whole /64 network and can use any address in it, so the network counts.
 */
const networkKey = (ip) => (net.isIPv6(ip) ? ipv6Prefix(ip, 4) : ip || "");

const visitorKey = (req) => networkKey(getClientIp(req));

module.exports = { getClientIp, cameThroughCloudflare, hostName, tidyHostName, visitorKey, networkKey, ipv6Prefix };
