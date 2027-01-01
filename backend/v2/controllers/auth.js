const jwt = require("jsonwebtoken");
const prisma = require("../prisma/client");
const bcryptjs = require("bcryptjs");
const crypto = require("crypto");

const { successResponse, errorResponse } = require("../utils/response");
const ERRORS = require("../constants/errorCodes");
const {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} = require("../validators/auth");
const { hashPassword, passwordChangeCutoff } = require("../utils/password");
const { sendPasswordResetEmail } = require("../services/emailService");
const {
  ACTIONS,
  startConfirmation,
  returnedConfirmation,
  startedConfirmation,
  finishConfirmation,
  forgetStart,
} = require("../utils/accountOwner");
const { noticePasswordChanged } = require("../utils/accountNotices");
const config = require("../config/environment");
const { getClientIp } = require("../utils/clientIp");
const { sanitizeIp } = require("../utils/logSanitizer");
const telegramService = require("../services/telegramService");
const logger = require("../utils/logger");
const sentryService = require("../services/sentry");
const googleOAuthService = require("../services/googleOAuth");
const githubOAuthService = require("../services/githubOAuth");

const validateSession = (req, res) => {
  const user = req.user;
  const guest = req.guest;

  if (user) {
    return successResponse(res, {
      user,
    });
  } else if (guest) {
    return successResponse(res, {
      guest,
    });
  } else {
    return errorResponse(res, ERRORS.UNAUTHORIZED);
  }
};

const createGuestSession = async (req, res) => {
  // If guest cookie exists, verify it's still valid before rejecting
  if (req.cookies.guestToken) {
    try {
      jwt.verify(req.cookies.guestToken, config.security.jwt.guestSecret, {
        algorithms: ["HS256"],
        issuer: "linkkk-api",
        audience: "linkkk-guests",
      });
      // Token is valid - user already has an active guest session
      return errorResponse(res, ERRORS.GUEST_SESSION_EXISTS);
    } catch {
      // Token is invalid/expired - clear cookie and allow creating new session
      res.clearCookie("guestToken", {
        httpOnly: config.security.cookies.httpOnly,
        secure: config.security.cookies.secure,
        sameSite: config.security.cookies.sameSite,
      });
    }
  }

  try {
    const guestSession = await prisma.guestSession.create({
      data: {
        createdAt: new Date(),
      },
    });

    const token = jwt.sign(
      { guestSessionId: guestSession.id },
      config.security.jwt.guestSecret,
      {
        expiresIn: config.security.jwt.guestExpiresIn,
        algorithm: "HS256",
        issuer: "linkkk-api",
        audience: "linkkk-guests",
      }
    );

    res.cookie("guestToken", token, {
      maxAge: config.security.cookies.guestMaxAge,
      httpOnly: config.security.cookies.httpOnly,
      secure: config.security.cookies.secure,
      sameSite: "lax", // Must be "lax" to survive OAuth redirects (Google/GitHub → backend callback)
    });
    return successResponse(
      res,
      {
        guestSession,
      },
      201
    );
  } catch (error) {
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const register = async (req, res) => {
  try {
    const guest = req.guest;
    const { username, email, password } = req.body;

    const validate = registerSchema.safeParse(req.body);
    if (!validate.success) {
      const issues = validate.error.issues.map((issue) => {
        return {
          field: issue.path[0],
          message: issue.message,
        };
      });

      return errorResponse(res, ERRORS.INVALID_DATA, issues);
    }

    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ username }, { email }],
      },
    });

    if (existingUser) {
      return errorResponse(res, ERRORS.USER_EXISTS);
    }

    // SECURITY: Use bcrypt with 12 rounds (OWASP recommendation)
    const hashedPassword = await bcryptjs.hash(password, 12);
    const user = await prisma.user.create({
      data: {
        username,
        email,
        password: hashedPassword,
      },
    });

    // Transferir links y limpiar sesión guest si existe
    if (guest && guest.guestSessionId) {
      await transferLinks(guest.guestSessionId, user.id);
      await deleteGuestSession(guest.guestSessionId);

      res.clearCookie("guestToken", {
        httpOnly: config.security.cookies.httpOnly,
        secure: config.security.cookies.secure,
        sameSite: config.security.cookies.sameSite,
      });
    }

    const token = jwt.sign({ id: user.id }, config.security.jwt.authSecret, {
      expiresIn: config.security.jwt.authExpiresIn,
      algorithm: "HS256",
      issuer: "linkkk-api",
      audience: "linkkk-users",
    });

    res.cookie("token", token, {
      maxAge: config.security.cookies.authMaxAge,
      httpOnly: config.security.cookies.httpOnly,
      secure: config.security.cookies.secure,
      sameSite: config.security.cookies.sameSite,
    });

    // Log registration
    logger.info("User registered successfully", {
      type: "AUTH",
      userId: user.id,
    });

    // Notify Telegram (non-blocking)
    telegramService.notifyRegistration(email, username).catch(() => {});

    return successResponse(
      res,
      {
        user: {
          id: user.id,
          username,
          email,
          role: user.role,
        },
      },
      201
    );
  } catch (error) {
    logger.error("Error during registration", {
      type: "AUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "registration" },
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const login = async (req, res) => {
  try {
    const guest = req.guest;
    const { usernameOrEmail, password } = req.body;

    const validate = loginSchema.safeParse(req.body);
    if (!validate.success) {
      return errorResponse(res, ERRORS.INVALID_DATA);
    }

    const user = await prisma.user.findFirst({
      where: {
        OR: [{ username: usernameOrEmail }, { email: usernameOrEmail }],
      },
    });

    if (!user) {
      return errorResponse(res, ERRORS.INVALID_CREDENTIALS);
    }

    const isPasswordCorrect = await bcryptjs.compare(password, user.password);

    if (!isPasswordCorrect) {
      return errorResponse(res, ERRORS.INVALID_CREDENTIALS);
    }

    // Banned accounts get the same answer as a wrong password, so a login
    // probe cannot tell a ban apart from bad credentials.
    if (user.blockedAt) {
      logger.warn("Login attempt on blocked account", {
        type: "AUTH",
        userId: user.id,
        ip: sanitizeIp(getClientIp(req)),
      });
      return errorResponse(res, ERRORS.INVALID_CREDENTIALS);
    }

    // Transferir links y limpiar sesión guest si existe
    if (guest && guest.guestSessionId) {
      await transferLinks(guest.guestSessionId, user.id);
      await deleteGuestSession(guest.guestSessionId);

      res.clearCookie("guestToken", {
        httpOnly: config.security.cookies.httpOnly,
        secure: config.security.cookies.secure,
        sameSite: config.security.cookies.sameSite,
      });
    }

    const token = jwt.sign({ id: user.id }, config.security.jwt.authSecret, {
      expiresIn: config.security.jwt.authExpiresIn,
      algorithm: "HS256",
      issuer: "linkkk-api",
      audience: "linkkk-users",
    });

    res.cookie("token", token, {
      maxAge: config.security.cookies.authMaxAge,
      httpOnly: config.security.cookies.httpOnly,
      secure: config.security.cookies.secure,
      sameSite: config.security.cookies.sameSite,
    });

    // Log login
    logger.info("User logged in successfully", {
      type: "AUTH",
      userId: user.id,
      ip: sanitizeIp(getClientIp(req)),
    });

    // Notify Telegram (non-blocking)
    telegramService
      .notifyLogin(user.email, user.username, "Login normal")
      .catch(() => {});

    return successResponse(res, {
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    logger.error("Error during login", {
      type: "AUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "login" },
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// ============================================================================
// PASSWORD RECOVERY
// ============================================================================

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const RESET_REQUEST_COOLDOWN_MS = 2 * 60 * 1000; // one email every 2 minutes per account

const hashResetToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

/**
 * POST /auth/forgot-password
 * Always answers the same way, whether or not the address has an account,
 * so the endpoint cannot be used to find out who is registered.
 */
const forgotPassword = async (req, res) => {
  const validate = forgotPasswordSchema.safeParse(req.body);
  if (!validate.success) {
    return errorResponse(res, ERRORS.INVALID_DATA);
  }

  const { email, locale } = validate.data;

  // The work happens after the response is decided, off the request path:
  // response time must not depend on whether the account exists.
  const issueToken = async () => {
    const user = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true, email: true, blockedAt: true },
    });
    if (!user) return;
    // A banned account must not be able to set a password and sign in.
    // The response is already the generic one, so nothing is revealed.
    if (user.blockedAt) {
      logger.warn("Password reset requested for blocked account", {
        type: "AUTH",
        userId: user.id,
        ip: sanitizeIp(getClientIp(req)),
      });
      return;
    }

    const recent = await prisma.passwordResetToken.findFirst({
      where: {
        userId: user.id,
        createdAt: { gt: new Date(Date.now() - RESET_REQUEST_COOLDOWN_MS) },
      },
      select: { id: true },
    });
    if (recent) return;

    const token = crypto.randomBytes(32).toString("hex");

    // A new request replaces any earlier link
    const issued = await prisma.$transaction(async (tx) => {
      // Takes turns with a change of email: the address that is leaving must
      // not receive a link once it is no longer the one of the account
      const same = await tx.user.updateMany({
        where: { id: user.id, email: user.email },
        data: { email: user.email },
      });
      if (same.count !== 1) return false;

      await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: hashResetToken(token),
          expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        },
      });
      return true;
    });
    if (!issued) return;

    const resetUrl = `${config.frontend.url}/auth/reset-password?token=${token}`;
    await sendPasswordResetEmail({ toEmail: user.email, resetUrl, locale });

    logger.info("Password reset requested", {
      type: "AUTH",
      userId: user.id,
      ip: sanitizeIp(getClientIp(req)),
    });
  };

  issueToken().catch((error) => {
    logger.error("Error issuing password reset token", {
      type: "AUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "forgot_password" },
    });
  });

  return successResponse(res, { requested: true });
};

/**
 * POST /auth/reset-password
 * Consumes a reset token and sets the new password. Every existing session
 * of the account stops working; the user signs in again with the new one.
 */
const resetPassword = async (req, res) => {
  const validate = resetPasswordSchema.safeParse(req.body);
  if (!validate.success) {
    const issues = validate.error.issues.map((issue) => ({
      field: issue.path[0],
      message: issue.message,
    }));
    // A malformed token is reported exactly like an unknown one
    if (issues.some((issue) => issue.field === "token")) {
      return errorResponse(res, ERRORS.INVALID_RESET_TOKEN);
    }
    return errorResponse(res, ERRORS.INVALID_DATA, issues);
  }

  try {
    const { token, password } = validate.data;
    const tokenHash = hashResetToken(token);
    const hashedPassword = await hashPassword(password);
    const now = new Date();
    const cutoff = passwordChangeCutoff();

    const account = await prisma.$transaction(async (tx) => {
      // Claiming the token and checking it is one atomic statement, so two
      // simultaneous requests cannot both use the same link.
      const claimed = await tx.passwordResetToken.updateMany({
        where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) return null;

      const record = await tx.passwordResetToken.findUnique({
        where: { tokenHash },
        select: { userId: true, user: { select: { blockedAt: true, email: true } } },
      });

      // A link issued before the ban must not be usable afterwards. The
      // token stays consumed and the answer is the same as for a bad link.
      if (record.user.blockedAt) {
        await tx.passwordResetToken.deleteMany({
          where: { userId: record.userId },
        });
        return null;
      }

      await tx.user.update({
        where: { id: record.userId },
        data: { password: hashedPassword, passwordChangedAt: cutoff.date },
      });
      await tx.passwordResetToken.deleteMany({
        where: { userId: record.userId },
      });

      return { userId: record.userId, email: record.user.email };
    });

    if (!account) {
      return errorResponse(res, ERRORS.INVALID_RESET_TOKEN);
    }
    const { userId } = account;
    noticePasswordChanged(userId, account.email);

    // The browser that reset the password may hold an old session too
    res.clearCookie("token", {
      httpOnly: config.security.cookies.httpOnly,
      secure: config.security.cookies.secure,
      sameSite: config.security.cookies.sameSite,
    });

    logger.info("Password reset completed", {
      type: "AUTH",
      userId,
      ip: sanitizeIp(getClientIp(req)),
    });

    return successResponse(res, { reset: true });
  } catch (error) {
    logger.error("Error resetting password", {
      type: "AUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "reset_password" },
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const logout = (req, res) => {
  // Clear both cookies
  res.clearCookie("token", {
    httpOnly: config.security.cookies.httpOnly,
    secure: config.security.cookies.secure,
    sameSite: config.security.cookies.sameSite,
  });

  res.clearCookie("guestToken", {
    httpOnly: config.security.cookies.httpOnly,
    secure: config.security.cookies.secure,
    sameSite: config.security.cookies.sameSite,
  });

  return successResponse(res, {
    message: "Logged out successfully",
  });
};

const transferLinks = async (guestSessionId, userId) => {
  try {
    await prisma.link.updateMany({
      where: {
        guestSessionId: guestSessionId,
      },
      data: {
        userId: userId,
        guestSessionId: null,
      },
    });
  } catch (error) {
    console.error("Error transferring guest links:", error);
  }
};

const deleteGuestSession = async (id) => {
  try {
    await prisma.guestSession.delete({
      where: {
        id,
      },
    });
  } catch (error) {
    console.log(error);
  }
};

// OAuth sign-in of a banned account ends like any other failed OAuth
// attempt, with nothing that tells a ban apart from a provider error.
const rejectBlockedOAuth = (res, user, provider) => {
  logger.warn("OAuth login attempt on blocked account", {
    type: "OAUTH",
    userId: user.id,
    provider,
  });
  return res.redirect(`${config.frontend.url}/auth/login?error=oauth_failed`);
};

// Redirects user to Google's authorization page
const googleAuth = async (req, res) => {
  try {
    // Generate CSRF state token
    const state = crypto.randomBytes(32).toString("hex");

    // Store state in cookie for verification in callback
    res.cookie("oauth_state", state, {
      maxAge: 10 * 60 * 1000, // 10 minutes
      httpOnly: true,
      secure: config.security.cookies.secure,
      sameSite: "lax", // Must be "lax" for OAuth redirects from Google/GitHub
    });

    // Generate Google authorization URL
    const authUrl = googleOAuthService.getAuthorizationUrl(state);

    // Redirect to Google
    res.redirect(authUrl);
  } catch (error) {
    logger.error("Error initiating Google OAuth", {
      type: "OAUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "oauth-init" },
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// Processes the OAuth callback from Google
const googleCallback = async (req, res) => {
  const returned = returnedConfirmation(req);
  if (returned) return confirmAccount(req, res, returned, "google");

  try {
    const { code, state } = req.query;
    const storedState = req.cookies.oauth_state;

    // Verify state parameter (CSRF protection) — constant-time comparison
    const stateValid =
      state &&
      storedState &&
      state.length === storedState.length &&
      crypto.timingSafeEqual(Buffer.from(state), Buffer.from(storedState));
    if (!stateValid) {
      logger.warn("OAuth state mismatch", {
        type: "OAUTH",
        receivedState: state,
        storedState: storedState,
      });
      return res.redirect(
        `${config.frontend.url}/auth/login?error=oauth_failed`
      );
    }

    // Clear state cookie
    res.clearCookie("oauth_state");

    if (!code) {
      logger.warn("OAuth callback missing authorization code", {
        type: "OAUTH",
      });
      return res.redirect(
        `${config.frontend.url}/auth/login?error=oauth_failed`
      );
    }

    // Exchange code for tokens
    const tokenData = await googleOAuthService.exchangeCodeForToken(code);
    const { access_token } = tokenData;

    // Get user info from Google
    const googleUser = await googleOAuthService.getUserInfo(access_token);
    const { id: googleId, email, name } = googleUser;

    // Check if user already exists with this Google account
    let user = await prisma.user.findFirst({
      where: {
        oauthProvider: "google",
        oauthId: googleId,
      },
    });

    if (user) {
      if (user.blockedAt) {
        return rejectBlockedOAuth(res, user, "google");
      }

      // User exists with this Google account - log them in
      logger.info("User logged in via Google OAuth", {
        type: "OAUTH",
        userId: user.id,
      });

      // Notify Telegram (non-blocking)
      telegramService
        .notifyLogin(user.email, user.username, "Google OAuth")
        .catch(() => {});
    } else {
      // Check if a user with this email already exists (password-based account)
      const existingUser = await prisma.user.findUnique({
        where: { email },
      });

      if (existingUser) {
        // A banned account must not be reachable by linking a new provider
        if (existingUser.blockedAt) {
          return rejectBlockedOAuth(res, existingUser, "google");
        }

        // Email exists - redirect to account linking confirmation page
        // Store pending OAuth data in a temporary cookie for linking
        const linkingToken = jwt.sign(
          {
            provider: "google",
            oauthId: googleId,
            email,
            name,
            type: "oauth_link",
          },
          config.security.jwt.authSecret,
          { expiresIn: "10m" }
        );

        res.cookie("oauth_link_token", linkingToken, {
          maxAge: 10 * 60 * 1000, // 10 minutes
          httpOnly: true,
          secure: config.security.cookies.secure,
          sameSite: "lax", // Must be "lax" for OAuth redirect to link-account page
        });

        logger.info("OAuth account linking required", {
          type: "OAUTH",
          existingUserId: existingUser.id,
        });

        return res.redirect(
          `${
            config.frontend.url
          }/auth/link-account?provider=google&email=${encodeURIComponent(
            email
          )}`
        );
      }

      // New user - create account
      // Generate unique username from email or name
      let username = (name || email.split("@")[0])
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");

      // Ensure username is unique
      let usernameExists = await prisma.user.findUnique({
        where: { username },
      });

      let counter = 1;
      while (usernameExists) {
        username = `${username}${counter}`;
        usernameExists = await prisma.user.findUnique({
          where: { username },
        });
        counter++;
      }

      user = await prisma.user.create({
        data: {
          username,
          email,
          password: null, // OAuth users don't have passwords
          oauthProvider: "google",
          oauthId: googleId,
        },
      });

      logger.info("User registered via Google OAuth", {
        type: "OAUTH",
        userId: user.id,
      });

      // Notify Telegram (non-blocking)
      telegramService
        .notifyRegistration(email, username, "Google OAuth")
        .catch(() => {});
    }

    // Transfer guest links if there's a guest session
    const guest = req.guest;
    if (guest && guest.guestSessionId) {
      await transferLinks(guest.guestSessionId, user.id);
      await deleteGuestSession(guest.guestSessionId);

      res.clearCookie("guestToken", {
        httpOnly: config.security.cookies.httpOnly,
        secure: config.security.cookies.secure,
        sameSite: config.security.cookies.sameSite,
      });
    }

    // Generate JWT token
    const token = jwt.sign({ id: user.id }, config.security.jwt.authSecret, {
      expiresIn: config.security.jwt.authExpiresIn,
      algorithm: "HS256",
      issuer: "linkkk-api",
      audience: "linkkk-users",
    });

    res.cookie("token", token, {
      maxAge: config.security.cookies.authMaxAge,
      httpOnly: config.security.cookies.httpOnly,
      secure: config.security.cookies.secure,
      sameSite: config.security.cookies.sameSite,
    });

    // Redirect to frontend
    res.redirect(`${config.frontend.url}/dashboard`);
  } catch (error) {
    logger.error("Error during Google OAuth callback", {
      type: "OAUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "oauth-callback" },
    });
    return res.redirect(`${config.frontend.url}/auth/login?error=oauth_failed`);
  }
};

// Redirect user to GitHub's authorization page
const githubAuth = async (req, res) => {
  try {
    // Generate CSRF state token
    const state = crypto.randomBytes(32).toString("hex");

    // Store state in cookie for verification in callback
    res.cookie("oauth_state", state, {
      maxAge: 10 * 60 * 1000, // 10 minutes
      httpOnly: true,
      secure: config.security.cookies.secure,
      sameSite: "lax", // Must be "lax" for OAuth redirects from Google/GitHub
    });

    // Generate GitHub authorization URL
    const authUrl = githubOAuthService.getAuthorizationUrl(state);

    // Redirect to GitHub
    res.redirect(authUrl);
  } catch (error) {
    logger.error("Error initiating GitHub OAuth", {
      type: "OAUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "oauth-init" },
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// Processes the OAuth callback from GitHub
const githubCallback = async (req, res) => {
  const returned = returnedConfirmation(req);
  if (returned) return confirmAccount(req, res, returned, "github");

  try {
    const { code, state } = req.query;
    const storedState = req.cookies.oauth_state;

    // Verify state parameter (CSRF protection) — constant-time comparison
    const stateValid =
      state &&
      storedState &&
      state.length === storedState.length &&
      crypto.timingSafeEqual(Buffer.from(state), Buffer.from(storedState));
    if (!stateValid) {
      logger.warn("OAuth state mismatch", {
        type: "OAUTH",
        receivedState: state,
        storedState: storedState,
      });
      return res.redirect(
        `${config.frontend.url}/auth/login?error=oauth_failed`
      );
    }

    // Clear state cookie
    res.clearCookie("oauth_state");

    if (!code) {
      logger.warn("OAuth callback missing authorization code", {
        type: "OAUTH",
      });
      return res.redirect(
        `${config.frontend.url}/auth/login?error=oauth_failed`
      );
    }

    // Exchange code for tokens
    const tokenData = await githubOAuthService.exchangeCodeForToken(code);
    const { access_token } = tokenData;

    // Get user info from GitHub
    const githubUser = await githubOAuthService.getUserInfo(access_token);
    const { id: githubId, email, name } = githubUser;

    // Check if user already exists with this GitHub account
    let user = await prisma.user.findFirst({
      where: {
        oauthProvider: "github",
        oauthId: githubId,
      },
    });

    if (user) {
      if (user.blockedAt) {
        return rejectBlockedOAuth(res, user, "github");
      }

      // User exists with this GitHub account - log them in
      logger.info("User logged in via GitHub OAuth", {
        type: "OAUTH",
        userId: user.id,
      });

      // Notify Telegram (non-blocking)
      telegramService
        .notifyLogin(user.email, user.username, "GitHub OAuth")
        .catch(() => {});
    } else {
      // Check if a user with this email already exists (password-based account)
      const existingUser = await prisma.user.findUnique({
        where: { email },
      });

      if (existingUser) {
        // A banned account must not be reachable by linking a new provider
        if (existingUser.blockedAt) {
          return rejectBlockedOAuth(res, existingUser, "github");
        }

        // Email exists - redirect to account linking confirmation page
        // Store pending OAuth data in a temporary cookie for linking
        const linkingToken = jwt.sign(
          {
            provider: "github",
            oauthId: githubId,
            email,
            name,
            type: "oauth_link",
          },
          config.security.jwt.authSecret,
          { expiresIn: "10m" }
        );

        res.cookie("oauth_link_token", linkingToken, {
          maxAge: 10 * 60 * 1000, // 10 minutes
          httpOnly: true,
          secure: config.security.cookies.secure,
          sameSite: "lax", // Must be "lax" for OAuth redirect to link-account page
        });

        logger.info("OAuth account linking required", {
          type: "OAUTH",
          existingUserId: existingUser.id,
        });

        return res.redirect(
          `${
            config.frontend.url
          }/auth/link-account?provider=github&email=${encodeURIComponent(
            email
          )}`
        );
      }

      // New user - create account
      // Generate unique username from email or name
      let username = (name || email.split("@")[0])
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");

      // Ensure username is unique
      let usernameExists = await prisma.user.findUnique({
        where: { username },
      });

      let counter = 1;
      while (usernameExists) {
        username = `${username}${counter}`;
        usernameExists = await prisma.user.findUnique({
          where: { username },
        });
        counter++;
      }

      user = await prisma.user.create({
        data: {
          username,
          email,
          password: null, // OAuth users don't have passwords
          oauthProvider: "github",
          oauthId: githubId,
        },
      });

      logger.info("User registered via GitHub OAuth", {
        type: "OAUTH",
        userId: user.id,
      });

      // Notify Telegram (non-blocking)
      telegramService
        .notifyRegistration(email, username, "GitHub OAuth")
        .catch(() => {});
    }

    // Transfer guest links if there's a guest session
    const guest = req.guest;
    if (guest && guest.guestSessionId) {
      await transferLinks(guest.guestSessionId, user.id);
      await deleteGuestSession(guest.guestSessionId);

      res.clearCookie("guestToken", {
        httpOnly: config.security.cookies.httpOnly,
        secure: config.security.cookies.secure,
        sameSite: config.security.cookies.sameSite,
      });
    }

    // Generate JWT token
    const token = jwt.sign({ id: user.id }, config.security.jwt.authSecret, {
      expiresIn: config.security.jwt.authExpiresIn,
      algorithm: "HS256",
      issuer: "linkkk-api",
      audience: "linkkk-users",
    });

    res.cookie("token", token, {
      maxAge: config.security.cookies.authMaxAge,
      httpOnly: config.security.cookies.httpOnly,
      secure: config.security.cookies.secure,
      sameSite: config.security.cookies.sameSite,
    });

    // Redirect to frontend
    res.redirect(`${config.frontend.url}/dashboard`);
  } catch (error) {
    logger.error("Error during GitHub OAuth callback", {
      type: "OAUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "oauth-callback" },
    });
    return res.redirect(`${config.frontend.url}/auth/login?error=oauth_failed`);
  }
};

const oauthServices = { google: googleOAuthService, github: githubOAuthService };

// "1" when confirmed; "canceled", "expired" or "0" for the rest
const backToSettings = (res, result, action) =>
  res.redirect(`${config.frontend.url}/settings?confirmed=${result}${action ? `&action=${action}` : ""}`);

/**
 * GET /auth/oauth/confirm?action=email|password|delete
 * Sends an account without a password to its own provider, to confirm who is
 * there before a change in the settings. It doesn't sign in. The browser opens it
 * as a page, so it always answers with another page.
 */
const confirmOAuth = async (req, res) => {
  if (!req.user) return res.redirect(`${config.frontend.url}/auth/login?error=session_expired`);
  const { action } = req.query;
  if (!ACTIONS.includes(action)) return backToSettings(res, "0");
  const service = oauthServices[req.user.oauthProvider];
  if (!service) return backToSettings(res, "0", action);
  return res.redirect(service.getAuthorizationUrl(startConfirmation(res, req.user, action)));
};

// Coming back from there
const confirmAccount = async (req, res, { action }, provider) => {
  // It took too long, it was already used, or another tab started a newer one,
  // whose cookie has to stay
  const started = startedConfirmation(req);
  if (!started) return backToSettings(res, "expired", action);

  forgetStart(res);
  try {
    const { code, error } = req.query;
    if (!code) return backToSettings(res, error === "access_denied" ? "canceled" : "0", action);

    const { access_token } = await oauthServices[provider].exchangeCodeForToken(code);
    const { id } = await oauthServices[provider].getUserInfo(access_token);
    const confirmed = await finishConfirmation(res, started, provider, id);
    return backToSettings(res, confirmed ? "1" : "0", action);
  } catch (error) {
    logger.error("Error confirming an account", {
      type: "OAUTH",
      userId: started.id,
      error: error.message,
    });
    return backToSettings(res, "0", action);
  }
};

// Link OAuth account to a existing user
const linkOAuthAccount = async (req, res) => {
  try {
    const { password } = req.body;
    const linkingToken = req.cookies.oauth_link_token;

    // Verify linking token exists
    if (!linkingToken) {
      logger.warn("OAuth linking attempted without token", {
        type: "OAUTH",
      });
      return errorResponse(res, ERRORS.UNAUTHORIZED);
    }

    // Verify and decode linking token
    let tokenData;
    try {
      tokenData = jwt.verify(linkingToken, config.security.jwt.authSecret);
    } catch (error) {
      logger.warn("Invalid or expired OAuth linking token", {
        type: "OAUTH",
        error: error.message,
      });
      res.clearCookie("oauth_link_token");
      return errorResponse(res, ERRORS.UNAUTHORIZED);
    }

    // Verify token type
    if (tokenData.type !== "oauth_link") {
      logger.warn("Invalid OAuth linking token type", {
        type: "OAUTH",
        tokenType: tokenData.type,
      });
      res.clearCookie("oauth_link_token");
      return errorResponse(res, ERRORS.UNAUTHORIZED);
    }

    const { provider, oauthId, email, name } = tokenData;

    // Verify password was provided
    if (!password) {
      return errorResponse(res, ERRORS.INVALID_DATA);
    }

    // Find existing user by email
    const user = await prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      logger.warn("OAuth linking: user not found", {
        type: "OAUTH",
      });
      res.clearCookie("oauth_link_token");
      return errorResponse(res, ERRORS.INVALID_CREDENTIALS);
    }

    // Verify user has a password (not already an OAuth-only account)
    if (!user.password) {
      logger.warn("OAuth linking: account has no password", {
        type: "OAUTH",
        userId: user.id,
      });
      res.clearCookie("oauth_link_token");
      return errorResponse(res, ERRORS.INVALID_CREDENTIALS);
    }

    // Verify password is correct
    const isPasswordCorrect = await bcryptjs.compare(password, user.password);
    if (!isPasswordCorrect) {
      logger.warn("OAuth linking: incorrect password", {
        type: "OAUTH",
        userId: user.id,
      });
      return errorResponse(res, ERRORS.INVALID_CREDENTIALS);
    }

    if (user.blockedAt) {
      logger.warn("OAuth linking attempt on blocked account", {
        type: "OAUTH",
        userId: user.id,
      });
      res.clearCookie("oauth_link_token");
      return errorResponse(res, ERRORS.INVALID_CREDENTIALS);
    }

    // Check if this OAuth account is already linked to another user
    const existingOAuthUser = await prisma.user.findFirst({
      where: {
        oauthProvider: provider,
        oauthId: oauthId,
      },
    });

    if (existingOAuthUser && existingOAuthUser.id !== user.id) {
      logger.warn(
        `OAuth linking: ${provider} account already linked to another user`,
        {
          type: "OAUTH",
          provider,
          oauthId,
          existingUserId: existingOAuthUser.id,
          attemptedUserId: user.id,
        }
      );
      res.clearCookie("oauth_link_token");
      return errorResponse(res, {
        code: "OAUTH_ALREADY_LINKED",
        message: `This ${
          provider.charAt(0).toUpperCase() + provider.slice(1)
        } account is already linked to another Linkkk account`,
        statusCode: 409,
      });
    }

    // Update user with OAuth credentials
    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: {
        oauthProvider: provider,
        oauthId: oauthId,
      },
    });

    // Clear linking token
    res.clearCookie("oauth_link_token", {
      httpOnly: config.security.cookies.httpOnly,
      secure: config.security.cookies.secure,
      sameSite: config.security.cookies.sameSite,
    });

    // Transfer guest links if there's a guest session
    const guest = req.guest;
    if (guest && guest.guestSessionId) {
      await transferLinks(guest.guestSessionId, updatedUser.id);
      await deleteGuestSession(guest.guestSessionId);

      res.clearCookie("guestToken", {
        httpOnly: config.security.cookies.httpOnly,
        secure: config.security.cookies.secure,
        sameSite: config.security.cookies.sameSite,
      });
    }

    // Generate JWT token for session
    const token = jwt.sign(
      { id: updatedUser.id },
      config.security.jwt.authSecret,
      {
        expiresIn: config.security.jwt.authExpiresIn,
        algorithm: "HS256",
        issuer: "linkkk-api",
        audience: "linkkk-users",
      }
    );

    res.cookie("token", token, {
      maxAge: config.security.cookies.authMaxAge,
      httpOnly: config.security.cookies.httpOnly,
      secure: config.security.cookies.secure,
      sameSite: config.security.cookies.sameSite,
    });

    logger.info("OAuth account linked successfully", {
      type: "OAUTH",
      userId: updatedUser.id,
      provider: provider,
    });

    // Notify Telegram (non-blocking)
    telegramService
      .notifyLogin(
        updatedUser.email,
        updatedUser.username,
        `${provider.charAt(0).toUpperCase() + provider.slice(1)} OAuth (linked)`
      )
      .catch(() => {});

    return successResponse(res, {
      user: {
        id: updatedUser.id,
        username: updatedUser.username,
        email: updatedUser.email,
        role: updatedUser.role,
      },
    });
  } catch (error) {
    logger.error("Error during OAuth account linking", {
      type: "OAUTH",
      error: error.message,
      stack: error.stack,
    });
    sentryService.captureException(error, {
      tags: { type: "oauth-link" },
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const sendFeedback = async (req, res) => {
  try {
    const { message, anonymous } = req.body;
    const user = req.user;

    if (!message || !message.trim()) {
      return errorResponse(res, ERRORS.INVALID_DATA);
    }

    const trimmed = message.trim().slice(0, 1000);
    const username = anonymous ? null : user.username;
    const email = anonymous ? null : user.email;

    telegramService.notifyFeedback(trimmed, username, email).catch(() => {});

    return successResponse(res, { message: "Feedback received" });
  } catch (error) {
    logger.error("Error sending feedback", {
      type: "FEEDBACK",
      error: error.message,
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

module.exports = {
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
};
