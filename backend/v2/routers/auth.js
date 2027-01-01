const express = require("express");
const router = express.Router();
const { auth, authGuest, optionalGuest, optionalAuth } = require("../middlewares/auth");
const {
  authLimiter,
  validateLimiter,
  loginLimiter,
  registerLimiter,
  guestLimiter,
  oauthLimiter,
  feedbackLimiter,
  forgotPasswordLimiter,
  forgotPasswordEmailLimiter,
  resetPasswordLimiter,
} = require("../middlewares/security");
const {
  validateSession,
  createGuestSession,
  register,
  login,
  logout,
  googleAuth,
  googleCallback,
  githubAuth,
  githubCallback,
  confirmOAuth,
  linkOAuthAccount,
  sendFeedback,
  forgotPassword,
  resetPassword,
} = require("../controllers/auth");

router.get("/validate", validateLimiter, optionalAuth, validateSession);
router.post("/logout", authLimiter, auth, logout);

router.post("/guest", guestLimiter, createGuestSession);
router.post("/register", registerLimiter, optionalGuest, register);
router.post("/login", loginLimiter, optionalGuest, login);

// Password recovery
router.post(
  "/forgot-password",
  forgotPasswordLimiter,
  forgotPasswordEmailLimiter,
  forgotPassword
);
router.post("/reset-password", resetPasswordLimiter, resetPassword);

// OAuth routes
router.get("/oauth/confirm", oauthLimiter, optionalAuth, confirmOAuth);
router.get("/oauth/google", oauthLimiter, googleAuth);
router.get("/callback/google", oauthLimiter, optionalGuest, googleCallback);
router.get("/oauth/github", oauthLimiter, githubAuth);
router.get("/callback/github", oauthLimiter, optionalGuest, githubCallback);
router.post("/link-oauth", loginLimiter, optionalGuest, linkOAuthAccount);
router.post("/feedback", feedbackLimiter, auth, sendFeedback);

module.exports = router;
