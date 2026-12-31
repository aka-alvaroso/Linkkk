/**
 * @jest-environment node
 */

const { toStorableText } = require("../../v2/utils/text");

const EMOJI = "😀";
const HALF = EMOJI[0];
const OTHER_HALF = EMOJI[1];

describe("toStorableText", () => {
  it("leaves normal text alone", () => {
    expect(toStorableText("Otoño 2026 " + EMOJI, 50)).toBe("Otoño 2026 " + EMOJI);
  });

  it("cuts by whole characters", () => {
    expect(toStorableText("a".repeat(9) + EMOJI + "b", 10)).toBe("a".repeat(9) + EMOJI);
    expect(toStorableText(EMOJI.repeat(20), 10)).toBe(EMOJI.repeat(10));
  });

  it("drops what the database can't store", () => {
    expect(toStorableText(`a${HALF}b${OTHER_HALF}c\0d`, 10)).toBe("abcd");
    expect(toStorableText(HALF + EMOJI + OTHER_HALF, 10)).toBe(EMOJI);
    expect(toStorableText(`${HALF}\0${OTHER_HALF}`, 10)).not.toMatch(/\p{Surrogate}/u);
  });

  it("can end up empty", () => {
    expect(toStorableText(HALF, 10)).toBe("");
    expect(toStorableText("", 10)).toBe("");
  });
});
