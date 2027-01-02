/**
 * Where a redirect rule leads: ordinary addresses are accepted whatever words
 * they contain, and only http(s) addresses come out.
 *
 * @jest-environment node
 */

const { evaluateAction } = require("../../v2/utils/linkRulesEngine");
const { redirectActionSchema } = require("../../v2/validators/linkRules");

const resolve = async (url, longUrl = "https://example.com/") =>
  (await evaluateAction({ type: "redirect", settings: { url } }, { shortUrl: "abc123", longUrl })).url;

const ORDINARY = [
  "https://example.com/?utm_source=ig&utm_content=story",
  "https://example.com/?consent=1&month=5&config=a&version=2&on=1&onclick=x",
  "https://example.com/metadata:1",
  "https://example.com/?q=data:image&next=javascript:void(0)&file:1",
  "https://example.com/?q=<script",
  "https://example.com/{{name}}?x={{longUrl}}",
  "https://example.com/?price=$&&old=$1$$",
  "https://ejemplo.es/año/niño?q=ó",
  "https://user@example.com:8443/a#/route?x=1",
  "http://192.168.1.10/panel",
  `https://example.com/?q=${"a".repeat(4000)}`,
];

const DANGEROUS = [
  "javascript:alert(1)",
  "JavaScript:alert(1)",
  " javascript:alert(1)",
  "java\nscript:alert(1)",
  "javascript://example.com/%0aalert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "file:///etc/passwd",
  "blob:https://example.com/1",
  "ftp://example.com/",
  "//example.com",
  "/relative",
  "not an address",
  "",
];

describe.each(ORDINARY)("main address %s", (longUrl) => {
  it("does not get in the way of a rule that leads elsewhere", async () => {
    expect(await resolve("https://other.example/", longUrl)).toBe("https://other.example/");
  });

  it("is kept as it is by {{longUrl}}", async () => {
    expect(await resolve("{{longUrl}}", longUrl)).toBe(longUrl);
  });

  it("can be passed on as a parameter", async () => {
    const url = await resolve("https://other.example/?to={{longUrl}}&id={{shortUrl}}", longUrl);

    expect(new URL(url).searchParams.get("to")).toBe(longUrl);
    expect(new URL(url).searchParams.get("id")).toBe("abc123");
  });
});

it.each(ORDINARY.filter((url) => !url.includes("{{") && !url.includes("192.168")))(
  "accepts a rule that leads to %s",
  async (url) => {
    expect(await resolve(url)).toBe(url);
  }
);

it.each(DANGEROUS)("rejects %p, in the rule and as the main address", async (url) => {
  await expect(resolve(url)).rejects.toThrow();
  await expect(resolve("{{longUrl}}", url)).rejects.toThrow();
  await expect(resolve("{{longUrl}}#x", url)).rejects.toThrow();
});

it.each([
  ["http://localhost/"], ["http://127.0.0.1/"], ["http://10.0.0.1/"], ["http://169.254.169.254/"],
])("still rejects a rule that leads to the internal address %s", async (url) => {
  await expect(resolve(url)).rejects.toThrow();
});

it("has a maximum with its variables filled in", async () => {
  const longUrl = `https://example.com/?q=${"ñ".repeat(2000)}`;
  const once = await resolve("https://other.example/?a={{longUrl}}", longUrl);
  expect(new URL(once).searchParams.get("a")).toBe(longUrl);
  await expect(resolve(`https://other.example/?a=${"{{longUrl}}".repeat(180)}`, longUrl)).rejects.toThrow();
});

it("adds to the main address", async () => {
  expect(await resolve("{{longUrl}}?ref={{shortUrl}}", "https://example.com/a")).toBe("https://example.com/a?ref=abc123");
});

describe.each(["{{shortUrl}}", "{{other}}", "{{longurl}}", "https://example.com/{{other}}", "https://example.com/{{}}",
  "{{{longUrl}}}", "https://example.com/{{{longUrl}}}", "https://example.com/?to={{{shortUrl}}}", "https://example.com/{{constructor}}",
  "https://{{longUrl}}/x", "https://{{longUrl}}", "http://user@{{longUrl}}",
])(
  "a rule that leads to %s",
  (url) => {
    it("leads nowhere", async () => {
      await expect(resolve(url)).rejects.toThrow();
    });

    it("can no longer be saved", () => {
      expect(redirectActionSchema.safeParse({ type: "redirect", settings: { url } }).success).toBe(false);
    });
  }
);

it.each(["{{longUrl}}", "{{longUrl}}?a=1", "{{longUrl}}{{shortUrl}}", "https://{{shortUrl}}.example.com/", "https://example.com/{longUrl}", "https://example.com/?to={{longUrl}}&id={{shortUrl}}", "https://example.com/?utm_content=a"])(
  "%s can be saved",
  (url) => {
    expect(redirectActionSchema.safeParse({ type: "redirect", settings: { url } }).success).toBe(true);
  }
);

it.each([...DANGEROUS, " https://example.com/"])("%p cannot be saved", (url) => {
  expect(redirectActionSchema.safeParse({ type: "redirect", settings: { url } }).success).toBe(false);
});
