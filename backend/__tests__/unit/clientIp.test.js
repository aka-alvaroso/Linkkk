/**
 * @jest-environment node
 */

const fs = require("fs");
const path = require("path");
const express = require("express");
const request = require("supertest");
const config = require("../../v2/config/environment");
const { getClientIp, visitorKey } = require("../../v2/utils/clientIp");

const EDGE = "172.70.1.1";
const EDGE_V6 = "2606:4700:10::1";
const VISITOR = "203.0.113.7";

const app = express();
app.set("trust proxy", config.security.trustedProxies);
app.get("/", (req, res) => res.json({ ip: getClientIp(req) }));

const ipFor = async (headers) => (await request(app).get("/").set(headers)).body.ip;

describe("getClientIp", () => {
  it.each([
    ["linkkk.dev"],
    ["www.linkkk.dev"],
    ["api.linkkk.dev"],
    ["dev.linkkk.dev"],
    ["dev-api.linkkk.dev"],
    ["API.Linkkk.dev:443"],
  ])("is the visitor Cloudflare reports on %s", async (Host) => {
    for (const edge of [EDGE, EDGE_V6]) {
      expect(await ipFor({ Host, "X-Forwarded-For": edge, "CF-Connecting-IP": VISITOR })).toBe(VISITOR);
    }
  });

  it("is the same when the proxy keeps the whole chain", async () => {
    const chain = { Host: "linkkk.dev", "CF-Connecting-IP": VISITOR };

    expect(await ipFor({ ...chain, "X-Forwarded-For": `${VISITOR}, ${EDGE}` })).toBe(VISITOR);
    expect(await ipFor({ ...chain, "X-Forwarded-For": `1.1.1.1, ${VISITOR}, ${EDGE}` })).toBe(VISITOR);
  });

  it.each([
    ["a direct visitor", { Host: "go.customer.com", "X-Forwarded-For": VISITOR }, VISITOR],
    ["a direct visitor to our domain", { Host: "linkkk.dev", "X-Forwarded-For": VISITOR }, VISITOR],
    ["someone behind Cloudflare on a custom domain", { Host: "go.customer.com", "X-Forwarded-For": EDGE }, EDGE],
    ["a domain that only looks like ours", { Host: "evil-linkkk.dev", "X-Forwarded-For": EDGE }, EDGE],
    ["a name under our domain that isn't ours", { Host: "other.linkkk.dev", "X-Forwarded-For": EDGE }, EDGE],
    ["a name with something before it", { Host: "customer.com@api.linkkk.dev", "X-Forwarded-For": EDGE }, EDGE],
    ["a name with a path before it", { Host: "customer.com/api.linkkk.dev", "X-Forwarded-For": EDGE }, EDGE],
    ["a name with something after it", { Host: "api.linkkk.dev:443@customer.com", "X-Forwarded-For": EDGE }, EDGE],
    ["a domain that starts like ours", { Host: "linkkk.dev.customer.com", "X-Forwarded-For": EDGE }, EDGE],
    ["a local client", { Host: "localhost:4000" }, "127.0.0.1"],
    ["a local client that uses our domain", { Host: "linkkk.dev" }, "127.0.0.1"],
  ])("ignores a Cloudflare header sent by %s", async (_, headers, expected) => {
    expect(await ipFor({ ...headers, "CF-Connecting-IP": "9.9.9.9" })).toBe(expected);
  });

  it.each([["not an ip"], ["127.0.0.1"], ["::1"], ["::ffff:127.0.0.1"], [""], ["1.2.3.4, 5.6.7.8"], ["../../admin"]])(
    "falls back to the known address when the header is %p",
    async (value) => {
      expect(await ipFor({ Host: "linkkk.dev", "X-Forwarded-For": EDGE, "CF-Connecting-IP": value })).toBe(EDGE);
    }
  );

  it("is empty, and never this machine, when the forwarded address is not one", async () => {
    expect(await ipFor({ "X-Forwarded-For": "nonsense, ,;" })).toBe("");
  });

  it("writes an IPv4 inside an IPv6 as IPv4", () => {
    for (const ip of ["::ffff:203.0.113.7", "::ffff:cb00:7107", "::FFFF:203.0.113.7"]) {
      expect(getClientIp({ ip, headers: {} })).toBe(VISITOR);
    }
    expect(getClientIp({ ip: "::1", headers: {} })).toBe("127.0.0.1");
  });
});

describe("visitorKey", () => {
  const keyOf = (ip) => visitorKey({ ip, headers: {} });

  it("is the whole address in IPv4", () => {
    expect(keyOf(VISITOR)).toBe(VISITOR);
    expect(keyOf("203.0.113.8")).not.toBe(keyOf(VISITOR));
  });

  it("is the /64 network in IPv6, however it is written", () => {
    const key = keyOf("2001:db8:1:2::1");
    expect(keyOf("2001:0DB8:0001:0002:ffff:eeee:dddd:cccc")).toBe(key);
    expect(keyOf("2001:db8:1:3::1")).not.toBe(key);
    expect(keyOf("2001:db8:1::1")).not.toBe(key);
  });
});

it("is the only place that reads the address of a request", () => {
  const root = path.resolve(__dirname, "../..");
  const files = ["v2.js", ...fs.readdirSync(path.join(root, "v2"), { recursive: true }).map((f) => path.join("v2", f))]
    .filter((f) => f.endsWith(".js") && path.basename(f) !== "clientIp.js");

  const offenders = files.filter((f) =>
    /\breq\.ips?\b|remoteAddress|cf-connecting-ip|x-forwarded-for|x-real-ip/i.test(
      fs.readFileSync(path.join(root, f), "utf8")
    )
  );

  expect(files.length).toBeGreaterThan(50);
  expect(offenders).toEqual([]);
});
