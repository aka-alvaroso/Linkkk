const rateLimit = require("express-rate-limit");
const { errorResponse } = require("../utils/response");
const ERRORS = require("../constants/errorCodes");
const { limitConfirmation } = require("../utils/confirmationPages");
const config = require("../config/environment");
const { visitorKey } = require("../utils/clientIp");

// Handler simple para rate limiting
const rateLimitHandler = (req, res, next, options) => {
  return errorResponse(res, ERRORS.RATE_LIMIT_EXCEEDED);
};

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  // SECURITY: Use only IP for rate limiting (VUL-006 fix)
  // User-Agent can be easily spoofed to bypass limits
  keyGenerator: (req) => {
    return visitorKey(req);
  },
  handler: rateLimitHandler,
});

// Separate limiter for session validation - more permissive because:
// - Called on every page load/navigation
// - Multiple tabs share the same IP limit
// - No security risk (just reads session state)
const validateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: config.env.isDevelopment ? 1000 : 60, // 60 in prod (~4 validations/min)
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 : 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const identifier = req.body?.usernameOrEmail || "";
    return visitorKey(req) + ":" + identifier;
  },
  handler: rateLimitHandler,
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 :5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

const guestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 :10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

// Link limiters
const createLinkLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 :50,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

const updateLinkLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 :50,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

const getLinksLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 :100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

const linkValidatorLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 :50,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

// SECURITY: Strict rate limiting for password verification to prevent brute force
// 3 attempts per hour per IP+link (prevents targeted attacks)
const passwordVerifyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 :3, // Reduced from 5 to 3
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const shortUrl = req.params.shortUrl || "";
    return visitorKey(req) + ":" + shortUrl;
  },
  handler: rateLimitHandler,
});

// SECURITY: Global limit for password verification per link (prevents distributed attacks)
// 20 attempts per hour per link from all IPs combined
const passwordVerifyGlobalLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 :20, // Global limit per link
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const shortUrl = req.params.shortUrl || "";
    return `global:${shortUrl}`;
  },
  handler: (req, res, next, options) => {
    return errorResponse(res, {
      code: 'PASSWORD_VERIFY_LIMIT_EXCEEDED',
      message: 'Too many password attempts for this link. Please try again later.',
      statusCode: 429,
    });
  },
});

const getLinkAccessesLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 :100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

// SECURITY: OAuth-specific rate limiter
// More permissive than authLimiter because:
// - Users may click OAuth button multiple times (UX)
// - Google may retry callbacks on timeout
// - No brute force risk (Google handles authentication)
const oauthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: config.env.isDevelopment ? 1000 : 30, // 30 OAuth attempts per 15 min
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: limitConfirmation(rateLimitHandler),
});

// Rule CRUD operation limiters
const createRuleLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 :100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => visitorKey(req) + ":" + (req.user?.id || req.guest?.guestSessionId),
  handler: rateLimitHandler,
});

const updateRuleLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 :200,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => visitorKey(req) + ":" + (req.user?.id || req.guest?.guestSessionId),
  handler: rateLimitHandler,
});

const deleteRuleLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 :200,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => visitorKey(req) + ":" + (req.user?.id || req.guest?.guestSessionId),
  handler: rateLimitHandler,
});

// Tag & Group limiters
const createTagLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 : 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => visitorKey(req) + ":" + (req.user?.id || "anon"),
  handler: rateLimitHandler,
});

const updateTagLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 : 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => visitorKey(req) + ":" + (req.user?.id || "anon"),
  handler: rateLimitHandler,
});

const createGroupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => visitorKey(req) + ":" + (req.user?.id || "anon"),
  handler: rateLimitHandler,
});

const updateGroupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 : 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => visitorKey(req) + ":" + (req.user?.id || "anon"),
  handler: rateLimitHandler,
});

const feedbackLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

// Public redirect endpoint — generous limit to allow viral traffic, but
// stops scrapers/bots from flooding the DB with fake Access records and
// triggering rule webhooks/emails at scale.
const redirectLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: config.env.isDevelopment ? 10000 : 120, // 2 redirects/sec per IP
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: (req, res) => {
    const shortUrl = req.params.shortUrl || "";
    return res.redirect(302, `${config.frontend.url}/429?url=${shortUrl}`);
  },
});

// Logo upload rate limiter - stricter limits for file uploads
const logoUploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 100 : 10, // 10 uploads per hour in production
  standardHeaders: true,
  legacyHeaders: false,
  // Only for signed-in accounts (authUser runs first), so the account is enough
  keyGenerator: (req) => `user:${req.user.id}`,
  handler: rateLimitHandler,
});

// Password recovery: requesting a reset sends an email, so it is limited both
// per IP and per target address (stops using the endpoint to flood an inbox).
const forgotPasswordLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 : 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

const forgotPasswordEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 : 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    "forgot:" + String(req.body?.email || "").trim().toLowerCase().slice(0, 254),
  handler: rateLimitHandler,
});

// Tokens are 256 random bits, so this only needs to stop abuse, not guessing.
const resetPasswordLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: config.env.isDevelopment ? 1000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: visitorKey,
  handler: rateLimitHandler,
});

module.exports = {
  authLimiter,
  forgotPasswordLimiter,
  forgotPasswordEmailLimiter,
  resetPasswordLimiter,
  validateLimiter,
  loginLimiter,
  registerLimiter,
  guestLimiter,
  oauthLimiter,
  createLinkLimiter,
  updateLinkLimiter,
  getLinksLimiter,
  linkValidatorLimiter,
  passwordVerifyLimiter,
  passwordVerifyGlobalLimiter,
  getLinkAccessesLimiter,
  createRuleLimiter,
  updateRuleLimiter,
  deleteRuleLimiter,
  feedbackLimiter,
  logoUploadLimiter,
  createTagLimiter,
  updateTagLimiter,
  createGroupLimiter,
  updateGroupLimiter,
  redirectLimiter,
};
