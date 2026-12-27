/**
 * @jest-environment node
 */

const { evaluateLinkRules } = require("../../v2/utils/linkRulesEngine");
const { notifySettingsSchema } = require("../../v2/validators/linkRules");

const link = (rule, extraRules = []) => ({
  shortUrl: "abc123",
  longUrl: "https://example.com/destination",
  rules: [
    {
      id: "n1",
      priority: 0,
      enabled: true,
      match: "AND",
      conditions: [],
      actionType: "notify",
      actionSettings: { sendEmail: true },
      ...rule,
    },
    ...extraRules,
  ],
});

const notified = async (rule, context) =>
  (await evaluateLinkRules(link(rule), context)).notifications.length;

describe("notify and datacenter visits", () => {
  it("stays quiet for a datacenter visit by default but still redirects", async () => {
    const result = await evaluateLinkRules(link({}), { isDatacenter: true });
    expect(result.notifications).toHaveLength(0);
    expect(result.action).toEqual({ type: "redirect", url: "https://example.com/destination" });
  });

  it("notifies for a visit that isn't from a datacenter", async () => {
    expect(await notified({}, { isDatacenter: false })).toBe(1);
  });

  it("notifies for a datacenter visit when the owner opts in", async () => {
    const actionSettings = { sendEmail: true, includeDatacenter: true };
    expect(await notified({ actionSettings }, { isDatacenter: true })).toBe(1);
  });

  it("mutes regardless of conditions unrelated to the kind of traffic", async () => {
    const conditions = [{ field: "country", operator: "in", value: ["ES"] }];
    expect(await notified({ conditions }, { isDatacenter: true, country: "ES" })).toBe(0);
  });

  it.each([
    ["is_datacenter", "equals", true, {}],
    ["is_vpn", "equals", true, { isVPN: true }],
    ["ip", "in", ["8.8.8.0/24"], { ip: "8.8.8.8" }],
  ])("respects a rule that targets %s", async (field, operator, value, extra) => {
    const conditions = [{ field, operator, value }];
    expect(await notified({ conditions }, { isDatacenter: true, ...extra })).toBe(1);
  });

  it("respects a burst rule, whose hits come mostly from datacenters", async () => {
    const conditions = [{ field: "burst", operator: "equals", value: { links: 2, seconds: 10 } }];
    const ts = Date.now();
    const recentHits = [{ linkId: 1, ts }, { linkId: 2, ts }];
    expect(await notified({ conditions }, { isDatacenter: true, recentHits })).toBe(1);
  });

  it("mutes a notify used as the else action too", async () => {
    const rule = {
      conditions: [{ field: "country", operator: "in", value: ["ES"] }],
      actionType: "block_access",
      actionSettings: {},
      elseActionType: "notify",
      elseActionSettings: { sendEmail: true },
    };
    expect(await notified(rule, { isDatacenter: true, country: "US" })).toBe(0);
    expect(await notified(rule, { isDatacenter: false, country: "US" })).toBe(1);
  });

  it("keeps includeDatacenter through validation", () => {
    expect(notifySettingsSchema.parse({ sendEmail: true, includeDatacenter: true })).toEqual({
      sendEmail: true,
      includeDatacenter: true,
    });
  });
});
