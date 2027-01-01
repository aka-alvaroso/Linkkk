/**
 * @jest-environment node
 */

jest.mock("../../v2/prisma/client", () => ({}));

const { truncateIp, cleanReason } = require("../../v2/utils/blockedAccess");
const { networkKey } = require("../../v2/utils/clientIp");

describe("truncateIp", () => {
  it.each([
    ["203.0.113.77", "203.0.113.0"],
    ["2001:db8:1234:5678:9abc:def0:1234:5678", "2001:db8:1234::"],
    ["2001:db8::1", "2001:db8:0::"],
    ["1::2:3:4:5:6:7", "1:0:2::"],
    ["::1", "0:0:0::"],
    ["::ffff:203.0.113.77", "0:0:0::"],
    ["fe80::1%eth0", "fe80:0:0::"],
    ["", ""],
    [undefined, ""],
    ["not an ip", ""],
  ])("turns %s into %s", (ip, expected) => {
    expect(truncateIp(ip)).toBe(expected);
  });
});

describe("networkKey", () => {
  it.each([
    ["the exact IPv4", "203.0.113.77", "203.0.113.77"],
    ["the /64 network of an IPv6", "2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:2"],
    ["the same network however it is written", "2001:0DB8:1:2::9", "2001:db8:1:2"],
    ["the text itself when it isn't an IP", "unknown", "unknown"],
    ["nothing when there is nothing", undefined, ""],
  ])("is %s", (_, ip, expected) => {
    expect(networkKey(ip)).toBe(expected);
  });
});

describe("cleanReason", () => {
  it("shows the text the owner typed, not its escaped form", () => {
    expect(cleanReason("Tom &amp; Jerry&#x27;s &lt;b&gt;")).toBe("Tom & Jerry's <b>");
  });

  it("keeps 120 characters, the last one an ellipsis when it was cut", () => {
    expect(cleanReason("a".repeat(120))).toBe("a".repeat(120));
    expect(cleanReason("a".repeat(121))).toBe(`${"a".repeat(119)}…`);
  });

  it("never leaves half an emoji at the cut", () => {
    expect(cleanReason("a".repeat(119) + "😀")).toBe("a".repeat(119) + "😀");
    expect(cleanReason("a".repeat(118) + "😀bb")).toBe(`${"a".repeat(118)}😀…`);
  });

  it("drops what the database can't store", () => {
    expect(cleanReason(`a${"😀"[0]}b\0c`)).toBe("abc");
  });

  it.each([[undefined], [null], [""], ["   "]])("is null for %p", (value) => {
    expect(cleanReason(value)).toBeNull();
  });
});
