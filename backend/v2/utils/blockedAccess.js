const net = require("net");
const validator = require("validator");
const prisma = require("../prisma/client");
const logger = require("./logger");
const telegramService = require("../services/telegramService");
const { parseBrowser } = require("./browser");
const { claimBlockedAccess, MAX_TOTAL } = require("./blockedAccessQuota");

const MAX_REASON_LENGTH = 120;

/**
 * Drops the part of an IP that points to a single connection: the last number
 * of an IPv4, everything after the first three groups of an IPv6.
 */
const truncateIp = (ip) => {
  if (net.isIPv4(ip)) return `${ip.split(".").slice(0, 3).join(".")}.0`;
  if (!net.isIPv6(ip)) return "";

  const groups = (part) => (part ? part.split(":") : []);
  const [head, tail] = ip.split("%")[0].split("::").map(groups);
  if (tail) {
    // "::" stands for the missing groups; an embedded IPv4 takes the place of two
    const written = [...head, ...tail].reduce((n, group) => n + (group.includes(".") ? 2 : 1), 0);
    head.push(...Array(8 - written).fill("0"), ...tail);
  }
  return `${head.slice(0, 3).join(":")}::`;
};

/** Rule reasons are stored HTML-escaped; here they are shown as plain text. */
const cleanReason = (reason) => {
  // By character, not by code unit, so an emoji is never left in half
  const text = [...validator.unescape(reason || "").trim()];
  if (text.length > MAX_REASON_LENGTH) text.splice(MAX_REASON_LENGTH - 1, Infinity, "…");
  return text.join("") || null;
};

/**
 * Saves a visit stopped by a rule, within the limits of blockedAccessQuota.
 * Never throws: the visitor gets the same answer whether it is saved or not.
 */
const trackBlockedAccess = async (link, { userAgent, ip, country, isVpn, isDatacenter, source, blockLabel }) => {
  try {
    const { allowed, alert } = claimBlockedAccess({ linkId: link.id, ip });
    if (alert) telegramService.notifyBlockedAccessLimit(MAX_TOTAL).catch(() => {});
    if (!allowed) return;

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
    logger.error("Failed to save blocked access", {
      shortUrl: link.shortUrl,
      error: error.message,
    });
  }
};

module.exports = { trackBlockedAccess, truncateIp, cleanReason };
