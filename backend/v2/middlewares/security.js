const rateLimit = require("express-rate-limit");
const { errorResponse } = require("../utils/response");
const ERRORS = require("../constants/errorCodes");
const { tooManyProviderAttempts } = require("../utils/confirmationPages");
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

// What getting in, leaving and recovering the password need. It counts by address:
// the browser still sends its old session, and whoever stole it may have used it up.
const GETTING_IN =
  /^\/(csrf-token|auth\/(login|logout|register|guest|forgot-password|reset-password|link-oauth|oauth|callback))(\/|$)/i;
const generalKey = (req) => (GETTING_IN.test(req.path) ? null : sessionKey(req));

/**
 * Runs before anything else. A browser asks for permission before most requests
 * and those questions carry no session, so the ones from our site don't count.
 */
const generalLimiter = (handler) =>
  limiter({
    windowMs: QUARTER,
    max: (req) => (generalKey(req) ? 1500 : 3000),
    keyGenerator: (req) => generalKey(req) || visitorKey(req),
    skip: (req) =>
      req.method === "OPTIONS" && config.frontend.allowedOrigins.includes(req.headers.origin),
    handler,
  });

/**
 * The most an address can ask for, whatever its sessions, questions from the
 * browser included. Visits have their own limits and don't count here.
 */
const addressCeiling = (handler) => byVisitor(QUARTER, 10000, { devMax: 100000, handler });

// ============================================
// VISITS
// ============================================

// The visitor sees a page of the site, in their language. The one that asks for
// the password of a link gets an answer it can show.
const tooManyVisits = (req, res) => {
  res.set("Cache-Control", "no-store");
  if (req.method === "POST") return rateLimitHandler(req, res);
  return res.redirect(
    302,
    `${config.frontend.url}/429?url=${encodeURIComponent(req.params.shortUrl || "")}`
  );
};

// Hundreds of people can open a QR at once from the same wifi. The limits for
// the hour and the day keep one address from filling the database.
const visitLimiters = [
  byVisitor(MINUTE, 1000, { devMax: 10000, handler: tooManyVisits }),
  byVisitor(HOUR, 6000, { devMax: 100000, handler: tooManyVisits }),
  byVisitor(24 * HOUR, 30000, { devMax: 1000000, handler: tooManyVisits }),
];

// SECURITY: comparing a password is slow for the server, also when it is the
// right one. There is room for a class or a talk on the same wifi; wrong ones have
// their own limits (passwordAttempts.js).
const passwordVerifyLimiter = byVisitor(QUARTER, 300, { handler: tooManyVisits });

// ============================================
// GETTING IN
// ============================================

// SECURITY: insisting on one account from one address
const tooManyLogins = (req, res) => errorResponse(res, ERRORS.LOGIN_LIMIT_EXCEEDED);
const loginLimiter = byVisitor(QUARTER, 5, {
  handler: tooManyLogins,
  keyGenerator: (req) =>
    visitorKey(req) + ":" + String(req.body?.usernameOrEmail || "").slice(0, 254),
});

// SECURITY: trying many accounts from one address. Only failures count, and it
// runs after loginLimiter so that what that one refuses isn't counted twice.
const loginAddressLimiter = byVisitor(QUARTER, 30, {
  handler: tooManyLogins,
  skipSuccessfulRequests: true,
});

const registerLimiter = byVisitor(HOUR, 5);
const guestLimiter = byVisitor(HOUR, 10);

// SECURITY: OAuth-specific rate limiter
// More permissive because:
// - Users may click OAuth button multiple times (UX)
// - Google may retry callbacks on timeout
// - No brute force risk (Google handles authentication)
const oauthLimiter = byVisitor(QUARTER, 30, { handler: tooManyProviderAttempts });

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

// By address too, so that a stolen session can't use up the turn of the owner
const byRequesterAndAddress = {
  keyGenerator: (req) => `${requesterKey(req)}:${visitorKey(req)}`,
};

// Every page asks for it once, also the ones visitors see. Without an answer the
// site takes the person for signed out.
const validateLimiter = byRequester(QUARTER, { account: 600 }, byRequesterAndAddress);

// Changing the details of the account, its password included
const authLimiter = byRequester(QUARTER, { account: 10 }, byRequesterAndAddress);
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
// Up to twenty rules in each
const createRuleBatchLimiter = byRequester(HOUR, { account: 100 });
const updateRuleLimiter = byRequester(HOUR, { account: 400, visitor: 200 });
// Also links, tags, groups and images
const deleteRuleLimiter = byRequester(HOUR, { account: 400, visitor: 200 });

const createTagLimiter = byRequester(HOUR, { account: 60 });
const createGroupLimiter = byRequester(HOUR, { account: 30 });
// Also putting tags on a link and links in a group
const updateTagLimiter = byRequester(HOUR, { account: 300, visitor: 120 });
const updateGroupLimiter = byRequester(HOUR, { account: 300, visitor: 120 });

// Uploads, for signed-in accounts only. The limit for the day counts what is
// really stored (imageQuota.js).
const uploadLimiter = byRequester(HOUR, { account: 40 }, {
  devMax: 100,
  handler: (req, res) => errorResponse(res, ERRORS.UPLOAD_HOUR_LIMIT_EXCEEDED),
});

module.exports = {
  addressCeiling,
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
  getLinkAccessesLimiter,
  createRuleLimiter,
  createRuleBatchLimiter,
  updateRuleLimiter,
  deleteRuleLimiter,
  feedbackLimiter,
  uploadLimiter,
  createTagLimiter,
  updateTagLimiter,
  createGroupLimiter,
  updateGroupLimiter,
  visitLimiters,
};
