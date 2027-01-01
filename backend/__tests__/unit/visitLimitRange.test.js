/**
 * @jest-environment node
 */

jest.mock("../../v2/prisma/client", () => ({
  $queryRaw: jest.fn(),
  link: { findUniqueOrThrow: jest.fn() },
}));

const prisma = require("../../v2/prisma/client");
const { admitVisit, hasVisitLimit, withTotalVisits, sameResultRange } = require("../../v2/utils/visitLimit");
const { evaluateConditions } = require("../../v2/utils/linkRulesEngine");

const condition = (operator, value) => ({ field: "access_count", operator, value });
const rule = (conditions, actionType = "block_access", extra = {}) => ({ conditions, actionType, ...extra });

describe("hasVisitLimit", () => {
  it.each([
    ["no rules", undefined, false],
    ["a rule without a count", [rule([{ field: "is_vpn", operator: "equals", value: true }])], false],
    ["a rule that only notifies", [rule([condition("equals", 5)], "notify")], false],
    ["a count that is not a number", [rule([condition("equals", null)])], false],
    ["a rule that blocks", [rule([condition("equals", 5)])], true],
    ["a rule that redirects", [rule([condition("less_than", 5)], "redirect")], true],
    ["a rule that notifies or else blocks", [rule([condition("less_than", 5)], "notify", { elseActionType: "block_access" })], true],
  ])("with %s", (_, rules, expected) => {
    expect(hasVisitLimit({ rules })).toBe(expected);
  });
});

describe("withTotalVisits", () => {
  it("adds them on links without a limit too, and leaves their rules as they are", () => {
    const link = { accessCount: 2, scanCount: 3, rules: [rule([condition("equals", 2)], "notify")] };
    expect(withTotalVisits(link)).toEqual({ ...link, accessCount: 5 });
  });

  it("adds clicks and scans, and only changes 'equals' in rules that block", () => {
    const link = {
      accessCount: 2,
      scanCount: 3,
      rules: [rule([condition("equals", 4)]), rule([condition("equals", 4)], "redirect")],
    };

    const seen = withTotalVisits(link);

    expect(seen.accessCount).toBe(5);
    expect(seen.rules.map((r) => r.conditions[0])).toEqual([condition("greater_than", 3), condition("equals", 4)]);
    expect(link.accessCount).toBe(2);
  });
});

describe("sameResultRange", () => {
  const conditions = [condition("equals", 3), condition("greater_than", 6), condition("less_than", 9), condition("equals", 0)];
  const results = (accessCount) =>
    Promise.all(conditions.map((c) => evaluateConditions([c], "AND", { accessCount })));

  it("is the widest one where the real evaluation does not change", async () => {
    for (let total = 0; total <= 12; total++) {
      const { from, to } = sameResultRange([rule(conditions)], total);
      const here = await results(total);

      expect(from).toBeLessThanOrEqual(total);
      expect(to).toBeGreaterThanOrEqual(total);
      for (let other = from; other <= Math.min(to, 15); other++) expect(await results(other)).toEqual(here);
      if (from > 0) expect(await results(from - 1)).not.toEqual(here);
      if (to < 15) expect(await results(to + 1)).not.toEqual(here);
    }
  });

  it("has no end after the last turning point", () => {
    expect(sameResultRange([rule([condition("equals", 3)])], 4)).toEqual({ from: 4, to: 2 ** 32 });
  });
});

it("lets nobody in when the visit can never be counted", async () => {
  prisma.$queryRaw.mockResolvedValue([]);
  prisma.link.findUniqueOrThrow.mockResolvedValue({ accessCount: 0, scanCount: 0 });
  const decide = jest.fn(async () => ({ enters: true }));
  const link = { id: 1, accessCount: 0, scanCount: 0, rules: [rule([condition("equals", 2)])] };

  await expect(admitVisit(link, "direct", decide)).rejects.toThrow("could not be counted");
  expect(decide.mock.calls.length).toBeLessThan(10);
});
