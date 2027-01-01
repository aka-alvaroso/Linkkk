/**
 * Who a request counts for in the limits: the account when there is one, the
 * address otherwise. People who share a connection don't share a quota.
 */

const jwt = require("jsonwebtoken");
const { verifyWithRotation } = require("./jwtSecrets");
const { visitorKey } = require("./clientIp");

/** For routes where the session has already been checked (`req.user`). */
const requesterKey = (req) => (req.user?.id ? `user:${req.user.id}` : visitorKey(req));

/**
 * For the limit that runs before everything else, when nobody has asked the
 * database yet: only the signature of the token is checked. Each session counts
 * apart, so one that was already closed can't use up the quota of the owner.
 */
const sessionKey = (req) => {
  const [, bearer] = /^Bearer (.+)$/.exec(req.headers.authorization || "") || [];
  const token = req.cookies?.token || bearer;
  if (!token) return null;
  try {
    const { id, iat } = verifyWithRotation(token, jwt, "auth", {
      algorithms: ["HS256"],
      issuer: "linkkk-api",
      audience: "linkkk-users",
    });
    return `session:${id}:${iat}`;
  } catch {
    return null;
  }
};

module.exports = { requesterKey, sessionKey };
