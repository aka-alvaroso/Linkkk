const bcryptjs = require("bcryptjs");

// bcrypt only reads the first 72 bytes of a password. Everything past this many
// characters is already beyond that, so cutting here never changes the result.
const MAX_CHARS_READ = 128;

const HASH_FORMAT = /^\$2[a-z]?\$\d{2}\$[./A-Za-z0-9]{53}$/;
// Costs this server has hashed passwords with: 10 until November 2025, 12 since.
const SERVER_HASH_FORMAT = /^\$2[aby]\$(10|12)\$[./A-Za-z0-9]{53}$/;

/**
 * Whether a value has the format of a bcrypt hash, whoever made it.
 */
const isPasswordHash = (value) =>
  typeof value === "string" && HASH_FORMAT.test(value);

/**
 * Whether a value is a hash this server could have made.
 */
const isServerPasswordHash = (value) =>
  typeof value === "string" && SERVER_HASH_FORMAT.test(value);

/**
 * Hash a password using bcrypt
 * @param {string} password - Plain text password
 * @returns {Promise<string>} Hashed password
 */
const hashPassword = async (password) => {
  // Using 12 rounds as recommended by OWASP (increased from 10)
  // This provides stronger protection against brute force attacks
  const saltRounds = 12;
  return await bcryptjs.hash(password.slice(0, MAX_CHARS_READ), saltRounds);
};

/**
 * Compare a plain text password with a hashed password. A stored value this
 * server did not make never matches, and is not computed at all.
 * @param {string} password - Plain text password
 * @param {string} hashedPassword - Hashed password
 * @returns {Promise<boolean>} True if passwords match
 */
const comparePassword = async (password, hashedPassword) => {
  if (!isServerPasswordHash(hashedPassword)) return false;
  return await bcryptjs.compare(password.slice(0, MAX_CHARS_READ), hashedPassword);
};

/**
 * Cut-off to store in User.passwordChangedAt when a password changes.
 * JWT `iat` only has one-second resolution, so the cut-off is the start of
 * the next second: every token issued up to now is strictly older than it,
 * including one issued in this same second.
 * @returns {{ date: Date, seconds: number }}
 */
const passwordChangeCutoff = () => {
  const seconds = Math.floor(Date.now() / 1000) + 1;
  return { date: new Date(seconds * 1000), seconds };
};

module.exports = {
  hashPassword,
  comparePassword,
  isPasswordHash,
  isServerPasswordHash,
  passwordChangeCutoff,
};
