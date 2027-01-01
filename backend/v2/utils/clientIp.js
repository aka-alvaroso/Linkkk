/**
 * The address of the visitor. This is the only place that reads it from the
 * request: everything else (limits, visits, rules, logs) asks here.
 *
 * Ways in:
 * - Our own domains: visitor -> Cloudflare -> Caddy -> backend. Caddy passes on
 *   the address of the Cloudflare server and Cloudflare sends the visitor's in
 *   CF-Connecting-IP.
 * - Custom domains: visitor -> Caddy -> backend. Caddy passes on the visitor's
 *   address. Any CF-Connecting-IP was written by whoever sent the request.
 * - Development: straight to the backend.
 */

const net = require("net");
const proxyaddr = require("proxy-addr");
const config = require("../config/environment");

const isTrustedProxy = proxyaddr.compile(config.security.trustedProxies);
const isLoopback = proxyaddr.compile("loopback");
const isCloudflare = (ip) => isTrustedProxy(ip) && !isLoopback(ip);

const isOwnHost = (req) => {
  const host = String(req.headers?.host || "").split(":")[0].toLowerCase();
  return host === "linkkk.dev" || host.endsWith(".linkkk.dev");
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

const getClientIp = (req) => {
  // Express works it out from the proxies we trust: the last address that isn't
  // one of them, or the Cloudflare server when that is all there is
  const known = req.ip || "";
  if (!net.isIP(known)) return "";

  if (isCloudflare(known) && isOwnHost(req)) {
    const reported = (req.headers["cf-connecting-ip"] || "").trim();
    // Nobody visits from this machine through Cloudflare
    if (net.isIP(reported) && !isLoopback(reported)) return normalize(reported);
  }

  return normalize(known);
};

/**
 * What counts as the same visitor for the limits. An IPv6 connection gets a
 * whole /64 network and can use any address in it, so the network counts.
 */
const networkKey = (ip) => (net.isIPv6(ip) ? ipv6Prefix(ip, 4) : ip || "");

const visitorKey = (req) => networkKey(getClientIp(req));

module.exports = { getClientIp, visitorKey, networkKey, ipv6Prefix };
