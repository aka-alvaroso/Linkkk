/**
 * Who is changing the account: an open session is not enough for what would let
 * somebody keep it or end it (the email, the password, deleting it).
 *
 * With a password, the password. Without one, having just signed in again with
 * the Google or GitHub of the account, which leaves a confirmation in a cookie of
 * its own: the session never carries it, so having the session doesn't help. It is
 * asked for one of these actions, and serves for no other.
 */

const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const prisma = require("../prisma/client");
const config = require("../config/environment");
const ERRORS = require("../constants/errorCodes");
const { verifyWithRotation } = require("./jwtSecrets");
const { comparePassword } = require("./password");
const { createQuota } = require("./quota");

const ACTIONS = ["email", "password", "delete"];

const CONFIRMATION_MS = 5 * 60 * 1000;
const START_MS = 10 * 60 * 1000;

const CONFIRMATION = { cookie: "account_confirmation", audience: "linkkk-account-confirmation" };
const START = { cookie: "oauth_confirm", audience: "linkkk-oauth-confirm" };

const cookieOptions = (sameSite) => ({
  httpOnly: true,
  secure: config.security.cookies.secure,
  sameSite,
});
// The provider sends the browser back from another site, so the first one is "lax"
const startOptions = cookieOptions("lax");
const confirmationOptions = cookieOptions(config.security.cookies.sameSite);

const sign = (claims, { audience }, ms) =>
  jwt.sign(claims, config.security.jwt.authSecret, {
    expiresIn: ms / 1000,
    algorithm: "HS256",
    issuer: "linkkk-api",
    audience,
  });

const read = (req, { cookie, audience }) => {
  try {
    return verifyWithRotation(req.cookies[cookie], jwt, "auth", {
      algorithms: ["HS256"],
      issuer: "linkkk-api",
      audience,
    });
  } catch {
    return null;
  }
};

/**
 * Remembers that this browser left to confirm an account.
 * @param {string} action - One of ACTIONS
 * @returns {string} state to send to the provider
 */
const startConfirmation = (res, user, action) => {
  const state = `confirm.${action}.${crypto.randomBytes(32).toString("hex")}`;
  res.cookie(START.cookie, sign({ id: user.id, action, state }, START, START_MS), {
    ...startOptions,
    maxAge: START_MS,
  });
  return state;
};

/**
 * Whether the browser comes back from confirming and not from signing in. Only the
 * address says it, which proves nothing: it just decides the page to go back to.
 * @returns {{ action?: string } | null}
 */
const returnedConfirmation = (req) => {
  const [, asked] = /^confirm\.([^.]*)\./.exec(String(req.query.state)) || [];
  if (asked === undefined) return null;
  return { action: ACTIONS.find((action) => action === asked) };
};

/**
 * The confirmation this browser left for, if it still serves.
 * @returns {{ id: number, action: string } | null}
 */
const startedConfirmation = (req) => {
  const started = read(req, START);
  return started && started.state === req.query.state ? started : null;
};

/**
 * Leaves the confirmation if the account of the provider is the one connected.
 * @returns {Promise<boolean>}
 */
const finishConfirmation = async (res, { id, action }, provider, oauthId) => {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { oauthProvider: true, oauthId: true, blockedAt: true },
  });
  if (!oauthId || !user || user.blockedAt) return false;
  if (user.oauthProvider !== provider || user.oauthId !== String(oauthId)) return false;

  res.cookie(CONFIRMATION.cookie, sign({ id, action }, CONFIRMATION, CONFIRMATION_MS), {
    ...confirmationOptions,
    maxAge: CONFIRMATION_MS,
  });
  return true;
};

const forgetStart = (res) => res.clearCookie(START.cookie, startOptions);
const forgetConfirmation = (res) => res.clearCookie(CONFIRMATION.cookie, confirmationOptions);

// By session, wherever it is used from: whoever has a stolen one can't go on
// guessing from other addresses, and the owner starts again by signing in.
const attempts = createQuota({
  windowMs: 15 * 60 * 1000,
  max: config.env.isDevelopment && !config.env.isTest ? 1000 : 10,
});

/**
 * Checks that the request comes from the owner of the account.
 *
 * Every change that asks for it moves `passwordChangedAt` or deletes the account.
 * The change must be made on `where`, so a confirmation, or a password that has
 * just been replaced, works once even if several requests arrive together.
 *
 * @param {import("express").Request} req - After `auth`
 * @param {string[]} actions - What the request is going to do, from ACTIONS
 * @returns {Promise<{ error: object } | { where: object, email: string }>}
 */
const checkOwner = async (req, actions) => {
  const { id } = req.user;
  const stored = await prisma.user.findUnique({
    where: { id },
    select: { email: true, password: true, passwordChangedAt: true },
  });
  if (!stored) return { error: ERRORS.UNAUTHORIZED };

  const { email, password, passwordChangedAt } = stored;
  const owner = { email, where: { id, password, passwordChangedAt } };

  if (!password) {
    const confirmation = read(req, CONFIRMATION);
    const since = passwordChangedAt ? Math.floor(passwordChangedAt.getTime() / 1000) : 0;
    return confirmation?.id === id &&
      confirmation.iat >= since &&
      actions.every((action) => action === confirmation.action)
      ? owner
      : { error: ERRORS.ACCOUNT_CONFIRMATION_REQUIRED };
  }

  const { currentPassword } = req.body ?? {};
  if (!currentPassword || typeof currentPassword !== "string") {
    return { error: ERRORS.CURRENT_PASSWORD_REQUIRED };
  }
  // Counted before comparing, so that many at once can't get ahead of it
  if (!attempts.take(`${id}:${req.sessionIssuedAt}`)) return { error: ERRORS.RATE_LIMIT_EXCEEDED };
  if (!(await comparePassword(currentPassword, password))) {
    return { error: ERRORS.CURRENT_PASSWORD_INVALID };
  }
  return owner;
};

module.exports = {
  ACTIONS,
  startConfirmation,
  returnedConfirmation,
  startedConfirmation,
  finishConfirmation,
  forgetStart,
  forgetConfirmation,
  checkOwner,
};
