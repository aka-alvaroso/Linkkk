const rateLimit = require("express-rate-limit");
const { errorResponse } = require("../utils/response");
const ERRORS = require("../constants/errorCodes");
const config = require("../config/environment");
const { visitorKey } = require("../utils/clientIp");
const { requesterKey, sessionKey } = require("../utils/requester");

const MINUTE = 60 * 1000;
const QUARTER = 15 * MINUTE;
const HOUR = 60 * MINUTE;

// Handler simple para rate limiting
const rateLimitHandler = (req, res) => errorResponse(res, ERRORS.RATE_LIMIT_EXCEEDED);

const limiter = ({ max, devMax = 1000, ...options }) =>
  rateLimit({
    max: config.env.isDevelopment ? devMax : max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: rateLimitHandler,
    ...options,
  });

/** By address, whoever asks: for what is done before having an account. */
const byVisitor = (windowMs, max, options) =>
  limiter({ windowMs, max, keyGenerator: visitorKey, ...options });

/**
 * By account, or by address when there isn't one. It has to run after the
 * middleware that loads the session.
 *
 * The figures for accounts come from an hour of heavy work: 60 links, each one
 * opened, edited in every tab and saved (what the editor asks for is listed in
 * rateLimitFigures.test.js), and at least twice that much.
 */
const byRequester = (windowMs, { account, visitor = account }, options) =>
  limiter({
    windowMs,
    max: (req) => (req.user?.id ? account : visitor),
    keyGenerator: requesterKey,
    ...options,
  });

// ============================================
// EVERYTHING BUT VISITS
// ============================================

/**
 * Runs before anything else. A browser asks for permission before most requests
 * and those questions carry no session, so the ones from our site don't count.
 */
const generalLimiter = (handler) =>
  limiter({
    windowMs: QUARTER,
    max: (req) => (sessionKey(req) ? 1500 : 3000),
    keyGenerator: (req) => sessionKey(req) || visitorKey(req),
    skip: (req) =>
      req.method === "OPTIONS" && config.frontend.allowedOrigins.includes(req.headers.origin),
    handler,
  });

// ============================================
// VISITS
// ============================================

// The visitor sees a page of the site, in their language
const tooManyVisits = (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.redirect(
    302,
    `${config.frontend.url}/429?url=${encodeURIComponent(req.params.shortUrl || "")}`
  );
};

// Hundreds of people can open a QR at once from the same wifi. The second limit
// keeps what one address can write in a day below what it was with 120 a minute.
const redirectLimiter = byVisitor(MINUTE, 1000, { devMax: 10000, handler: tooManyVisits });
const redirectHourLimiter = byVisitor(HOUR, 6000, { devMax: 100000, handler: tooManyVisits });

// SECURITY: wrong passwords of a link, by address. The next limit is the one
// that stops guessing, wherever it comes from.
const passwordVerifyLimiter = byVisitor(HOUR, 10, {
  skipSuccessfulRequests: true,
  keyGenerator: (req) => visitorKey(req) + ":" + (req.params.shortUrl || ""),
});

// SECURITY: Global limit for password verification per link (prevents distributed attacks)
// 20 attempts per hour per link from all IPs combined
const passwordVerifyGlobalLimiter = limiter({
  windowMs: HOUR,
  max: 20,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `global:${req.params.shortUrl || ""}`,
  handler: (req, res) =>
    errorResponse(res, {
      code: 'PASSWORD_VERIFY_LIMIT_EXCEEDED',
      message: 'Too many password attempts for this link. Please try again later.',
      statusCode: 429,
    }),
});

// ============================================
// GETTING IN
// ============================================

// SECURITY: insisting on one account from one address
const loginLimiter = byVisitor(QUARTER, 5, {
  keyGenerator: (req) =>
    visitorKey(req) + ":" + String(req.body?.usernameOrEmail || "").slice(0, 254),
});

// SECURITY: trying many accounts from one address. Only failures count, and it
// runs after loginLimiter so that what that one refuses isn't counted twice.
const loginAddressLimiter = byVisitor(QUARTER, 30, { skipSuccessfulRequests: true });

const registerLimiter = byVisitor(HOUR, 5);
const guestLimiter = byVisitor(HOUR, 10);

// SECURITY: OAuth-specific rate limiter
// More permissive because:
// - Users may click OAuth button multiple times (UX)
// - Google may retry callbacks on timeout
// - No brute force risk (Google handles authentication)
const oauthLimiter = byVisitor(QUARTER, 30);

// Password recovery: requesting a reset sends an email, so it is limited both
// per IP and per target address (stops using the endpoint to flood an inbox).
const forgotPasswordLimiter = byVisitor(HOUR, 5);
const forgotPasswordEmailLimiter = limiter({
  windowMs: HOUR,
  max: 3,
  keyGenerator: (req) =>
    "forgot:" + String(req.body?.email || "").trim().toLowerCase().slice(0, 254),
});

// Tokens are 256 random bits, so this only needs to stop abuse, not guessing.
const resetPasswordLimiter = byVisitor(HOUR, 10);

// ============================================
// SESSION AND ACCOUNT
// ============================================

// Every page asks for it once, also the ones visitors see
const validateLimiter = byRequester(QUARTER, { account: 600 });

// Changing the details of the account, its password included, and leaving
const authLimiter = byRequester(QUARTER, { account: 10 });
const feedbackLimiter = byRequester(HOUR, { account: 10 });

// ============================================
// PANEL
// ============================================

const getLinksLimiter = byRequester(HOUR, { account: 1200, visitor: 100 });
// Statistics and visits. An open link asks again while visits come in, every
// ten seconds at most (useLinkAccessEvent.ts)
const getLinkAccessesLimiter = byRequester(HOUR, { account: 1200, visitor: 100 });

const createLinkLimiter = byRequester(HOUR, { account: 200, visitor: 50 });
const updateLinkLimiter = byRequester(HOUR, { account: 400, visitor: 50 });

const createRuleLimiter = byRequester(HOUR, { account: 400, visitor: 100 });
const updateRuleLimiter = byRequester(HOUR, { account: 400, visitor: 200 });
// Also links, tags, groups and images
const deleteRuleLimiter = byRequester(HOUR, { account: 400, visitor: 200 });

const createTagLimiter = byRequester(HOUR, { account: 60 });
const createGroupLimiter = byRequester(HOUR, { account: 30 });
// Also putting tags on a link and links in a group
const updateTagLimiter = byRequester(HOUR, { account: 300, visitor: 120 });
const updateGroupLimiter = byRequester(HOUR, { account: 300, visitor: 120 });

// Uploads, for signed-in accounts only. What is stored costs money, so the day
// has a limit too: 100 images, without counting the files that are refused.
const uploadLimiters = [
  byRequester(HOUR, { account: 40 }, {
    devMax: 100,
    handler: (req, res) => errorResponse(res, ERRORS.UPLOAD_HOUR_LIMIT_EXCEEDED),
  }),
  byRequester(24 * HOUR, { account: 100 }, {
    skipFailedRequests: true,
    handler: (req, res) => errorResponse(res, ERRORS.UPLOAD_DAY_LIMIT_EXCEEDED),
  }),
];

module.exports = {
  generalLimiter,
  rateLimitHandler,
  authLimiter,
  forgotPasswordLimiter,
  forgotPasswordEmailLimiter,
  resetPasswordLimiter,
  validateLimiter,
  loginLimiter,
  loginAddressLimiter,
  registerLimiter,
  guestLimiter,
  oauthLimiter,
  createLinkLimiter,
  updateLinkLimiter,
  getLinksLimiter,
  passwordVerifyLimiter,
  passwordVerifyGlobalLimiter,
  getLinkAccessesLimiter,
  createRuleLimiter,
  updateRuleLimiter,
  deleteRuleLimiter,
  feedbackLimiter,
  uploadLimiters,
  createTagLimiter,
  updateTagLimiter,
  createGroupLimiter,
  updateGroupLimiter,
  redirectLimiter,
  redirectHourLimiter,
};
