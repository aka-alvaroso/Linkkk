/**
 * @jest-environment node
 */

const crypto = require("crypto");

const IP = "203.0.113.7";

/** The module as the server loads it with that secret. */
const sanitizerWith = (secret) => {
  const previous = process.env.V2_AUTH_SECRET_KEY;
  process.env.V2_AUTH_SECRET_KEY = secret;
  let sanitizer;
  jest.isolateModules(() => {
    sanitizer = require("../../v2/utils/logSanitizer");
  });
  process.env.V2_AUTH_SECRET_KEY = previous;
  return sanitizer;
};

describe("values hidden in the logs", () => {
  const SECRET = "a".repeat(64);
  const sanitizer = sanitizerWith(SECRET);

  it("are always the same for the same value, and different for another", () => {
    expect(sanitizer.sanitizeIp(IP)).toMatch(/^ip_[0-9a-f]{16}$/);
    expect(sanitizer.sanitizeIp(IP)).toBe(sanitizerWith(SECRET).sanitizeIp(IP));
    expect(sanitizer.sanitizeIp(IP)).not.toBe(sanitizer.sanitizeIp("203.0.113.8"));
  });

  it.each([
    ["sanitizeIp", IP],
    ["sanitizeEmail", "someone@example.com"],
    ["sanitizeUsername", "someone"],
  ])("cannot be worked out without the secret (%s)", (name, value) => {
    const hidden = sanitizer[name](value);
    const plain = crypto.createHash("sha256").update(value).digest("hex");

    expect(hidden).not.toContain(plain.slice(0, 16));
    expect(hidden).not.toBe(sanitizerWith("b".repeat(64))[name](value));
  });

  it("do not use the secret of the sessions as it is", () => {
    const direct = crypto.createHmac("sha256", SECRET).update(IP).digest("hex");
    expect(sanitizer.sanitizeIp(IP)).not.toContain(direct.slice(0, 16));
  });

  it("stay empty when there is no value", () => {
    expect(sanitizer.sanitizeIp("")).toBeNull();
    expect(sanitizer.sanitizeEmail(undefined)).toBeNull();
  });
});
