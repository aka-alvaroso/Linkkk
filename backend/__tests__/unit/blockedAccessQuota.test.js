/**
 * @jest-environment node
 */

const { claimBlockedAccess, _reset } = require("../../v2/utils/blockedAccessQuota");

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

const claim = (linkId, ip, now = NOW) => claimBlockedAccess({ linkId, ip }, now);

/** Claims `count` slots, each from its own IP, spread over links of 200. */
const fill = (count, now = NOW, firstLink = 1000) => {
  let allowed = 0;
  for (let i = 0; i < count; i++) {
    if (claim(firstLink + Math.floor(i / 200), `filler-${now}-${i}`, now).allowed) allowed++;
  }
  return allowed;
};

beforeEach(() => _reset());

describe("blocked access quota", () => {
  it("saves 5 per hour for the same IP and link, and not the 6th", () => {
    for (let i = 0; i < 5; i++) expect(claim(1, "a").allowed).toBe(true);
    expect(claim(1, "a").allowed).toBe(false);
  });

  it("counts each IP and each link apart", () => {
    for (let i = 0; i < 6; i++) claim(1, "a");
    expect(claim(1, "b").allowed).toBe(true);
    expect(claim(2, "a").allowed).toBe(true);
  });

  it("frees the slots of an IP exactly one hour later", () => {
    for (let i = 0; i < 5; i++) claim(1, "a");
    expect(claim(1, "a", NOW + HOUR - 1).allowed).toBe(false);
    expect(claim(1, "a", NOW + HOUR).allowed).toBe(true);
  });

  it("saves 200 per link in 24 hours, and not the 201st", () => {
    for (let i = 0; i < 200; i++) expect(claim(1, `ip-${i}`).allowed).toBe(true);
    expect(claim(1, "another").allowed).toBe(false);
    expect(claim(2, "another").allowed).toBe(true);
    expect(claim(1, "another", NOW + DAY - 1).allowed).toBe(false);
    expect(claim(1, "another", NOW + DAY).allowed).toBe(true);
  });

  it("saves 5,000 in total in 24 hours, and not the 5,001st", () => {
    expect(fill(4999)).toBe(4999);
    expect(claim(1, "last").allowed).toBe(true);
    expect(claim(2, "extra").allowed).toBe(false);
    expect(claim(2, "extra", NOW + DAY).allowed).toBe(true);
  });

  it("doesn't let rejected attempts extend the wait", () => {
    for (let i = 0; i < 5; i++) claim(1, "a");
    for (let i = 0; i < 50; i++) claim(1, "a", NOW + 30 * MINUTE);
    expect(claim(1, "a", NOW + HOUR).allowed).toBe(true);
  });

  it("gives a slot back when it wasn't used, once and only that one", () => {
    const claims = Array.from({ length: 5 }, () => claim(1, "a"));
    expect(claim(1, "a").allowed).toBe(false);

    claims[2].release();
    claims[2].release();

    expect(claim(1, "a").allowed).toBe(true);
    expect(claim(1, "a").allowed).toBe(false);
  });

  it("ignores a slot given back after it expired", () => {
    const old = claim(1, "a");
    for (let i = 0; i < 5; i++) claim(1, "a", NOW + DAY);
    old.release();
    expect(claim(1, "a", NOW + DAY).allowed).toBe(false);
  });

  it("asks for one alert per day when the total runs out, and none for the other limits", () => {
    for (let i = 0; i < 5; i++) claim(1, "a");
    expect(claim(1, "a")).toEqual({ allowed: false, alert: false });

    _reset();
    fill(5000);
    expect(claim(1, "a")).toEqual({ allowed: false, alert: true });
    expect(claim(1, "a")).toEqual({ allowed: false, alert: false });
    expect(claim(1, "a", NOW + HOUR)).toEqual({ allowed: false, alert: false });

    fill(5000, NOW + DAY, 3000);
    expect(claim(1, "a", NOW + DAY)).toEqual({ allowed: false, alert: true });
  });
});
