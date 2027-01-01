/**
 * The pages a person goes through while confirming their account with Google or
 * GitHub (accountOwner.js decides whether they did).
 */

const config = require("../config/environment");

/** What can be confirmed */
const ACTIONS = ["email", "password", "delete"];

/**
 * Whether the browser comes back from confirming and not from signing in. Only the
 * address says it, which proves nothing: it just decides the page to go back to.
 * @returns {{ action?: string } | null}
 */
const returnedConfirmation = (req) => {
  const { state } = req.query;
  if (typeof state !== "string") return null;
  const [, asked] = /^confirm\.([^.]*)\./.exec(state) || [];
  if (asked === undefined) return null;
  return { action: ACTIONS.find((action) => action === asked) };
};

/**
 * Ends a confirmation in the settings, with what happened: "1" when confirmed;
 * "canceled", "expired", "limited" or "0" for the rest.
 */
const backToSettings = (res, result, action) =>
  res.redirect(`${config.frontend.url}/settings?confirmed=${result}${action ? `&action=${action}` : ""}`);

/**
 * Answer of the limit of the routes of Google and GitHub. The browser opens them as
 * pages, so it goes back to the one it came from: the settings or signing in.
 */
const tooManyProviderAttempts = (req, res) => {
  const confirming = /^\/oauth\/confirm\/?$/i.test(req.path)
    ? { action: ACTIONS.find((action) => action === req.query.action) }
    : returnedConfirmation(req);
  return confirming
    ? backToSettings(res, "limited", confirming.action)
    : res.redirect(`${config.frontend.url}/auth/login?error=too_many_attempts`);
};

module.exports = { ACTIONS, returnedConfirmation, backToSettings, tooManyProviderAttempts };
