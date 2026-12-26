import { describe, expect, it } from "vitest";
import {
  ACCESSIBILITY_SUGGESTIONS,
  MAX_MATCH_TAG_LENGTH,
  MAX_MATCH_TAGS,
  NEED_SUGGESTIONS,
  OFFER_SUGGESTIONS,
  normalizeMatchTag,
  normalizeMatchTags,
} from "./match-tags";

describe("normalizeMatchTag", () => {
  it("lowercases and underscores spaced phrases the way the matcher expects", () => {
    expect(normalizeMatchTag("Math Tutoring")).toBe("math_tutoring");
    expect(normalizeMatchTag("  Wholesale Buyer! ")).toBe("wholesale_buyer");
    expect(normalizeMatchTag("WEB\tDEV")).toBe("web_dev");
  });

  it("keeps already-normalized tags stable (idempotent)", () => {
    for (const tag of ["math_tutoring", "web-dev", "maize", "daytime_only"]) {
      expect(normalizeMatchTag(tag)).toBe(tag);
    }
  });

  it("preserves unicode letters so non-English tags survive", () => {
    expect(normalizeMatchTag("français")).toBe("français");
    expect(normalizeMatchTag("Kiswahili")).toBe("kiswahili");
  });

  it("drops entries with nothing usable instead of storing empty strings", () => {
    expect(normalizeMatchTag("")).toBeNull();
    expect(normalizeMatchTag("   ")).toBeNull();
    expect(normalizeMatchTag("!!!")).toBeNull();
  });

  it("bounds stored length", () => {
    const long = normalizeMatchTag("a".repeat(MAX_MATCH_TAG_LENGTH + 20));
    expect(long).toHaveLength(MAX_MATCH_TAG_LENGTH);
  });
});

describe("normalizeMatchTags", () => {
  it("normalizes, dedupes (case/spacing variants collapse) and preserves order", () => {
    expect(
      normalizeMatchTags(["Math Tutoring", "math tutoring", "Farming", "  farming_"]),
    ).toEqual(["math_tutoring", "farming", "farming_"]);
  });

  it("caps the list at MAX_MATCH_TAGS", () => {
    const many = Array.from({ length: MAX_MATCH_TAGS + 10 }, (_, i) => `tag_${i}`);
    expect(normalizeMatchTags(many)).toHaveLength(MAX_MATCH_TAGS);
  });

  it("tolerates untrusted payloads without throwing", () => {
    expect(normalizeMatchTags(undefined)).toEqual([]);
    expect(normalizeMatchTags("math")).toEqual([]);
    expect(normalizeMatchTags([1, null, {}, "ok"])).toEqual(["ok"]);
  });

  it("removes punctuation-only entries from a mixed list", () => {
    expect(normalizeMatchTags(["!!", "web_dev", "??"])).toEqual(["web_dev"]);
  });
});

describe("curated suggestion vocabulary", () => {
  it("is already normalized so suggestions match stored form exactly", () => {
    for (const list of [OFFER_SUGGESTIONS, NEED_SUGGESTIONS, ACCESSIBILITY_SUGGESTIONS]) {
      for (const suggestion of list) {
        expect(normalizeMatchTag(suggestion)).toBe(suggestion);
      }
    }
  });

  it("has no duplicates across a list", () => {
    for (const list of [OFFER_SUGGESTIONS, NEED_SUGGESTIONS, ACCESSIBILITY_SUGGESTIONS]) {
      expect(new Set(list).size).toBe(list.length);
    }
  });
});
