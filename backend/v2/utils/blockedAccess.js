const net = require("net");
const validator = require("validator");
const prisma = require("../prisma/client");
const logger = require("./logger");
const telegramService = require("../services/telegramService");
const { parseBrowser } = require("./browser");
const { removeUnstorable } = require("./text");
const { claimBlockedAccess, MAX_TOTAL } = require("./blockedAccessQuota");

const MAX_REASON_LENGTH = 120;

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

/**
 * Drops the part of an IP that points to a single connection: the last number
 * of an IPv4, everything after the first three groups of an IPv6.
 */
const truncateIp = (ip) => {
  if (net.isIPv4(ip)) return `${ip.split(".").slice(0, 3).join(".")}.0`;
  return net.isIPv6(ip) ? `${ipv6Prefix(ip, 3)}::` : "";
};

/**
 * What counts as the same visitor for the limits. An IPv6 connection gets a
 * whole /64 network and can use any address in it, so the network counts.
 */
const quotaKey = (ip) => (net.isIPv6(ip) ? ipv6Prefix(ip, 4) : ip || "");

/** Rule reasons are stored HTML-escaped; here they are shown as plain text. */
const cleanReason = (reason) => {
  // By character, not by code unit, so an emoji is never left in half
  const text = [...removeUnstorable(validator.unescape(reason || "")).trim()];
  if (text.length > MAX_REASON_LENGTH) text.splice(MAX_REASON_LENGTH - 1, Infinity, "…");
  return text.join("") || null;
};

/**
 * Saves a visit stopped by a rule, within the limits of blockedAccessQuota.
 * Never throws: the visitor gets the same answer whether it is saved or not.
 */
const trackBlockedAccess = async (link, { userAgent, ip, country, isVpn, isDatacenter, source, blockLabel }) => {
  const { allowed, alert, release } = claimBlockedAccess({ linkId: link.id, ip: quotaKey(ip) });
  if (alert) telegramService.notifyBlockedAccessLimit(MAX_TOTAL).catch(() => {});
  if (!allowed) return;

  try {
    await prisma.blockedAccess.create({
      data: {
        linkId: link.id,
        ip: truncateIp(ip),
        country,
        browser: parseBrowser(userAgent),
        source,
        isVPN: isVpn,
        isDatacenter,
        reason: cleanReason(blockLabel),
      },
    });
  } catch (error) {
    release();
    logger.error("Failed to save blocked access", {
      shortUrl: link.shortUrl,
      error: error.message,
    });
  }
};

module.exports = { trackBlockedAccess, truncateIp, quotaKey, cleanReason };
