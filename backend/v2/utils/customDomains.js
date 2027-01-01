/**
 * The custom domains that are verified, to know whether to believe the address of
 * the visitor that Cloudflare sends with them (clientIp.js).
 *
 * All of them are read at once and kept for a minute, so the visits don't ask the
 * database one by one, whatever name they bring.
 */

const prisma = require("../prisma/client");
const logger = require("./logger");
const { cameThroughCloudflare, hostName } = require("./clientIp");

const KEEP_MS = 60 * 1000;

let active = new Set();
let readAt = -Infinity;
let reading = null;

const readActive = async () => {
  try {
    const rows = await prisma.customDomain.findMany({ where: { status: "ACTIVE" }, select: { domain: true } });
    active = new Set(rows.map(({ domain }) => domain));
  } catch (error) {
    // The ones known until now still stand, and it is tried again in a minute
    logger.warn("The custom domains could not be read", { type: "NETWORK", error: error.message });
  }
  readAt = Date.now();
  reading = null;
};

/** After verifying or deleting one, so that it doesn't wait for the minute. */
const forgetActiveDomains = () => {
  readAt = -Infinity;
};

/**
 * For the routes of visits only. A visit that reaches us straight never gets here:
 * what counts is who connects, and that can't be made up.
 */
const recogniseCustomDomain = async (req, res, next) => {
  if (cameThroughCloudflare(req)) {
    if (Date.now() - readAt >= KEEP_MS) await (reading ??= readActive());
    req.onActiveDomain = active.has(hostName(req));
  }
  next();
};

module.exports = { recogniseCustomDomain, forgetActiveDomains };
