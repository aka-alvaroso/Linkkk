/**
 * Who shares a quota in each limiter.
 *
 * @jest-environment node
 */

const express = require("express");
const request = require("supertest");
const config = require("../../v2/config/environment");
const { throughCloudflare } = require("../throughCloudflare");
const { addressCeiling, generalLimiter, rateLimitHandler, visitLimiters, ...security } = require("../../v2/middlewares/security");
const limiters = {
  ...security,
  visitMinuteLimiter: visitLimiters[0],
  visitHourLimiter: visitLimiters[1],
  visitDayLimiter: visitLimiters[2],
  ...require("../../v2/middlewares/rateLimiter"),
};

// The account and the address, so that a stolen session has its own count
const BY_ACCOUNT_AND_VISITOR = ["authLimiter", "validateLimiter"];
const BY_EMAIL = ["forgotPasswordEmailLimiter"];
// Before having a session, or for people who don't need one
const ALWAYS_BY_VISITOR = [
  "loginLimiter",
  "loginAddressLimiter",
  "registerLimiter",
  "guestLimiter",
  "oauthLimiter",
  "forgotPasswordLimiter",
  "resetPasswordLimiter",
  "passwordVerifyLimiter",
  "visitMinuteLimiter",
  "visitHourLimiter",
  "visitDayLimiter",
];
const BY_ACCOUNT = Object.keys(limiters).filter(
  (name) => ![...ALWAYS_BY_VISITOR, ...BY_ACCOUNT_AND_VISITOR, ...BY_EMAIL].includes(name)
);

const app = express();
app.set("trust proxy", config.security.trustedProxies);
app.use((req, res, next) => {
  if (req.headers["x-user"]) req.user = { id: Number(req.headers["x-user"]) };
  next();
});
for (const [name, limiter] of Object.entries(limiters)) {
  // Some only count the attempts that fail
  app.get(`/${name}/:shortUrl`, limiter, (req, res) => res.sendStatus(403));
}

/** How many requests the visitor has left after this one. */
const left = async (name, headers, user) => {
  const response = await request(app).get(`/${name}/abc`).set({ ...headers, ...(user && { "X-User": String(user) }) });
  return Number(response.headers["ratelimit-remaining"]);
};

it("covers every limiter", () => {
  expect(BY_ACCOUNT.length).toBe(16);
});

describe.each([...ALWAYS_BY_VISITOR, ...BY_ACCOUNT, ...BY_ACCOUNT_AND_VISITOR])("%s, without a session", (name) => {
  it("follows the visitor across Cloudflare servers and tells visitors apart", async () => {
    const first = await left(name, throughCloudflare("198.51.100.1", { edge: "172.70.1.1" }));
    const second = await left(name, throughCloudflare("198.51.100.1", { edge: "162.158.9.9" }));
    const other = await left(name, throughCloudflare("198.51.100.2", { edge: "172.70.1.1" }));

    expect(second).toBe(first - 1);
    expect(other).toBe(first);
  });

  it("counts an IPv6 network as one visitor", async () => {
    const first = await left(name, throughCloudflare("2001:db8:1:2::1"));
    const sameNetwork = await left(name, throughCloudflare("2001:db8:1:2:aaaa::9"));
    const other = await left(name, throughCloudflare("2001:db8:1:3::1"));

    expect(sameNetwork).toBe(first - 1);
    expect(other).toBe(first);
  });

  it("cannot be restarted with made-up headers on a custom domain", async () => {
    const direct = (fake) => throughCloudflare(fake, { edge: "198.51.100.50", host: "go.customer.com" });
    const first = await left(name, direct("1.1.1.1"));
    const second = await left(name, { ...direct("2.2.2.2"), "X-Real-IP": "3.3.3.3", "True-Client-IP": "4.4.4.4" });

    expect(second).toBe(first - 1);
  });
});

it.each(BY_ACCOUNT)("%s counts by account, wherever it connects from", async (name) => {
  const first = await left(name, throughCloudflare("198.51.100.1"), 7);
  const elsewhere = await left(name, throughCloudflare("203.0.113.9", { edge: "162.158.9.9" }), 7);
  const otherAccount = await left(name, throughCloudflare("198.51.100.1"), 8);

  expect(elsewhere).toBe(first - 1);
  expect(otherAccount).toBe(first);
});

it.each(BY_ACCOUNT_AND_VISITOR)("%s counts apart each account and each address", async (name) => {
  const first = await left(name, throughCloudflare("198.51.100.1"), 7);

  expect(await left(name, throughCloudflare("203.0.113.9"), 7)).toBe(first);
  expect(await left(name, throughCloudflare("198.51.100.1"), 8)).toBe(first);
  expect(await left(name, throughCloudflare("198.51.100.1"), 7)).toBe(first - 1);
});

it.each(ALWAYS_BY_VISITOR)("%s counts by address whoever asks", async (name) => {
  const first = await left(name, throughCloudflare("192.0.2.1"), 7);
  expect(await left(name, throughCloudflare("192.0.2.1"), 8)).toBe(first - 1);
});
