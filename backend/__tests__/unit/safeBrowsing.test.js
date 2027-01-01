/**
 * @jest-environment node
 */

jest.mock("../../v2/utils/logger", () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));
jest.mock("../../v2/services/telegramService", () => ({ notifySafeBrowsingQuota: jest.fn() }));

const safeBrowsing = require("../../v2/services/safeBrowsing");
const telegramService = require("../../v2/services/telegramService");

const okResponse = (body) => ({ ok: true, status: 200, json: async () => body });

describe("safeBrowsing.checkUrl", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.GOOGLE_SAFE_BROWSING_KEY = "test-key";
    delete process.env.SAFE_BROWSING_TIMEOUT_MS;
    safeBrowsing._resetCache();
    global.fetch = jest.fn();
  });

  afterAll(() => {
    global.fetch = originalFetch;
    delete process.env.GOOGLE_SAFE_BROWSING_KEY;
  });

  it("skips without calling Google when no key is configured", async () => {
    delete process.env.GOOGLE_SAFE_BROWSING_KEY;
    const result = await safeBrowsing.checkUrl("https://letreco.wasmer.app/");
    expect(result).toMatchObject({ flagged: false, skipped: "not_configured" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("flags a URL with matches and reports the threat types", async () => {
    global.fetch.mockResolvedValue(
      okResponse({
        matches: [
          { threatType: "SOCIAL_ENGINEERING" },
          { threatType: "SOCIAL_ENGINEERING" },
          { threatType: "MALWARE" },
        ],
      })
    );

    const result = await safeBrowsing.checkUrl("https://letreco.wasmer.app/");

    expect(result).toEqual({ flagged: true, threats: ["SOCIAL_ENGINEERING", "MALWARE"] });
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toContain("threatMatches:find?key=test-key");
    const body = JSON.parse(init.body);
    expect(body.threatInfo.threatEntries).toEqual([{ url: "https://letreco.wasmer.app/" }]);
    expect(body.threatInfo.threatTypes).toContain("SOCIAL_ENGINEERING");
  });

  it("treats an empty response as clean", async () => {
    global.fetch.mockResolvedValue(okResponse({}));
    const result = await safeBrowsing.checkUrl("https://example.com/");
    expect(result).toEqual({ flagged: false, threats: [] });
  });

  it("caches results per URL", async () => {
    global.fetch.mockResolvedValue(okResponse({ matches: [{ threatType: "MALWARE" }] }));

    await safeBrowsing.checkUrl("https://bad.example/");
    const second = await safeBrowsing.checkUrl("https://bad.example/");

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ flagged: true, cached: true });
  });

  it("fails open on API errors and does not cache them", async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });

    const first = await safeBrowsing.checkUrl("https://example.com/");
    await safeBrowsing.checkUrl("https://example.com/");

    expect(first).toMatchObject({ flagged: false, skipped: "api_error" });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("fails open on network errors", async () => {
    global.fetch.mockRejectedValue(new Error("ECONNRESET"));
    const result = await safeBrowsing.checkUrl("https://example.com/");
    expect(result).toMatchObject({ flagged: false, skipped: "network_error" });
  });

  it("fails open when Google is slower than the timeout", async () => {
    global.fetch.mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        })
    );

    const started = Date.now();
    const result = await safeBrowsing.checkUrl("https://slow.example/", { timeoutMs: 50 });

    expect(result).toMatchObject({ flagged: false, skipped: "timeout" });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("the daily quota", () => {
  const MINUTE = 60 * 1000;
  let now;

  beforeEach(() => {
    process.env.GOOGLE_SAFE_BROWSING_KEY = "test-key";
    safeBrowsing._resetCache();
    now = 1_800_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    telegramService.notifySafeBrowsingQuota.mockResolvedValue(true);
    global.fetch = jest.fn().mockResolvedValue(okResponse({}));
  });
  afterAll(() => delete process.env.GOOGLE_SAFE_BROWSING_KEY);

  const check = (url, account) => safeBrowsing.checkUrl(url, { account });
  const visit = (url, account = "user:1") => safeBrowsing.checkUrl(url, { account, visit: true });
  const google = {
    fails: () => global.fetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }),
    flags: () => global.fetch.mockResolvedValue(okResponse({ matches: [{ threatType: "MALWARE" }] })),
    clears: () => global.fetch.mockResolvedValue(okResponse({})),
  };
  const HOUR = 60 * MINUTE;

  it("does not use up anything while Google fails", async () => {
    google.fails();
    for (let i = 0; i < 700; i++) {
      expect((await visit(`https://example.com/${i}`)).skipped).toBe("api_error");
      await check(`https://example.com/${i}`, "user:1");
    }
    google.clears();
    for (let i = 0; i < 500; i++) expect((await visit(`https://example.com/${i}`)).skipped).toBeUndefined();
  });

  it("has one share for visits and another for saving", async () => {
    for (let i = 0; i < 500; i++) await visit(`https://example.com/${i}`);
    expect(await visit("https://example.com/new")).toMatchObject({ skipped: "account_quota" });
    for (let i = 0; i < 500; i++) {
      expect((await check(`https://example.org/${i}`, "user:1")).skipped).toBeUndefined();
    }
    expect(await check("https://example.com/new", "user:1")).toMatchObject({ skipped: "account_quota" });
  });

  it("asks Google once for everyone who arrives at the same time", async () => {
    await Promise.all(Array.from({ length: 600 }, () => visit("https://example.com/")));
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect((await visit("https://example.com/new")).skipped).toBeUndefined();
  });

  it("keeps something flagged until Google says that it is clean", async () => {
    google.flags();
    await check("https://bad.example/", "user:1");
    google.fails();
    for (const hours of [7, 24, 72]) {
      now += hours * HOUR;
      expect(await visit("https://bad.example/")).toMatchObject({ flagged: true, threats: ["MALWARE"] });
      expect(await check("https://bad.example/", "user:1")).toMatchObject({ flagged: true });
    }
    google.clears();
    expect(await visit("https://bad.example/")).toMatchObject({ flagged: false });
  });

  it("does not trust for more than a day that something was clean", async () => {
    await visit("https://example.com/", "user:2");
    now += 12 * HOUR;
    for (let i = 0; i < 500; i++) await visit(`https://example.org/${i}`);
    for (let i = 0; i < 500; i++) {
      if (i % 50 === 0) now += 31 * MINUTE;
      await visit(`https://example.org/${i % 50}`);
    }

    // user:1 has nothing left to ask with
    now += 6 * HOUR;
    expect(await visit("https://example.com/")).toMatchObject({ flagged: false, cached: true });
    now += 2 * HOUR;
    expect(await visit("https://example.com/")).toMatchObject({ skipped: "account_quota" });
  });

  it("lets an account ask about 500 new addresses a day, and says so after that", async () => {
    for (let i = 0; i < 500; i++) await check(`https://example.com/${i}`, "user:1");

    expect(await check("https://example.com/new", "user:1")).toMatchObject({ skipped: "account_quota" });
    expect(global.fetch).toHaveBeenCalledTimes(500);
    expect((await check("https://example.com/new", "user:2")).skipped).toBeUndefined();

    now += 24 * 60 * MINUTE;
    expect((await check("https://example.com/another", "user:1")).skipped).toBeUndefined();
  });

  it("keeps the last answer when an account has used up its repeated checks", async () => {
    global.fetch.mockResolvedValueOnce(okResponse({ matches: [{ threatType: "MALWARE" }] }));
    await visit("https://bad.example/");
    for (let i = 0; i < 20; i++) await visit(`https://example.com/${i}`);
    // Twenty busy addresses, checked again every half hour
    for (let round = 0; round < 40; round++) {
      now += 31 * MINUTE;
      for (let i = 0; i < 20; i++) await visit(`https://example.com/${i}`);
    }

    expect(global.fetch).toHaveBeenCalledTimes(21 + 500);
    expect(await visit("https://example.com/0")).toMatchObject({ flagged: false, cached: true });
    expect(await visit("https://bad.example/")).toMatchObject({ flagged: true });
    // New ones have their own count
    expect((await visit("https://example.com/new")).skipped).toBeUndefined();
  });

  it("does not warn about the quota when Google is not answering", async () => {
    google.fails();
    for (let i = 0; i < 4100; i++) await check(`https://example.com/${i}`, "user:1");
    global.fetch.mockRejectedValue(new Error("down"));
    for (let i = 0; i < 4100; i++) await check(`https://example.com/${i}`, "user:1");
    expect(global.fetch).toHaveBeenCalledTimes(8200);
    expect(telegramService.notifySafeBrowsingQuota).not.toHaveBeenCalled();
  });

  it("warns once a day before the quota of the whole site runs out", async () => {
    for (let i = 0; i < 7999; i++) await check(`https://example.com/${i}`, `user:${i % 100}`);
    expect(telegramService.notifySafeBrowsingQuota).not.toHaveBeenCalled();

    for (let i = 0; i < 5; i++) await check(`https://example.org/${i}`, "user:200");
    expect(telegramService.notifySafeBrowsingQuota.mock.calls).toEqual([[8000]]);
  });
});
