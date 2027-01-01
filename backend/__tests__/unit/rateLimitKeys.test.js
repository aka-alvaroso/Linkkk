/**
 * Who shares a quota in each limiter.
 *
 * @jest-environment node
 */

const express = require("express");
const request = require("supertest");
const config = require("../../v2/config/environment");
const { throughCloudflare } = require("../throughCloudflare");
const limiters = {
  ...require("../../v2/middlewares/security"),
  ...require("../../v2/middlewares/rateLimiter"),
};

const BY_ACCOUNT = ["logoUploadLimiter"];
const BY_LINK = ["passwordVerifyGlobalLimiter"];
const BY_EMAIL = ["forgotPasswordEmailLimiter"];
const BY_VISITOR = Object.keys(limiters).filter(
  (name) => ![...BY_ACCOUNT, ...BY_LINK, ...BY_EMAIL].includes(name)
);

const app = express();
app.set("trust proxy", config.security.trustedProxies);
app.use((req, res, next) => {
  req.user = { id: Number(req.headers["x-user"] || 1) };
  next();
});
for (const [name, limiter] of Object.entries(limiters)) {
  // 403: the password limiter only counts the failed attempts
  app.get(`/${name}/:shortUrl`, limiter, (req, res) => res.sendStatus(403));
}

/** How many requests the visitor has left after this one. */
const left = async (name, headers, user = 1) => {
  const response = await request(app).get(`/${name}/abc`).set({ ...headers, "X-User": String(user) });
  return Number(response.headers["ratelimit-remaining"]);
};

it("covers every limiter", () => {
  expect(BY_VISITOR.length).toBe(25);
});

describe.each(BY_VISITOR)("%s", (name) => {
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
