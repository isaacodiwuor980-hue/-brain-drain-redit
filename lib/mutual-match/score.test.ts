import { describe, expect, it } from "vitest";
import {
  MATCH_WEIGHTS,
  chronotypeOverlap,
  computeMatchScore,
  explainMatch,
  mutualUtility,
  normalizeBfi10,
  oceanAndStyle,
  oceanCompatibility,
  proximityScore,
  trustComponent,
  type MatchInputs,
  type OceanTraits,
} from "./score";
import { canonicalTag, tagVariants } from "./tags";

/**
 * Pins the master mutual-match formula: spec weights, bidirectional utility
 * with the 2× both-directions bonus, BFI-10 normalization, chronotype
 * cosine, proximity decay and neutral-when-missing semantics. Every test
 * uses hand-computed expectations — no snapshots, no AI.
 */

const baseInputs: MatchInputs = {
  myOffers: [],
  myNeeds: [],
  theirOffers: [],
  theirNeeds: [],
  myOcean: null,
  theirOcean: null,
  myCommVector: null,
  theirCommVector: null,
  myHourlyActivity: null,
  theirHourlyActivity: null,
  myH3Res8: null,
  theirH3Res8: null,
  h3GridDistance: null,
  myTrust: 0.5,
  theirTrust: 0.5,
};

const traits = (partial: Partial<OceanTraits> = {}): OceanTraits => ({
  openness: 0.5,
  conscientiousness: 0.5,
  extraversion: 0.5,
  agreeableness: 0.5,
  emotionalStability: 0.5,
  ...partial,
});

describe("MATCH_WEIGHTS", () => {
  it("pins the spec formula weights summing to 1", () => {
    expect(MATCH_WEIGHTS).toEqual({
      mutualUtility: 0.45,
      proximity: 0.25,
      oceanAndStyle: 0.15,
      chronotype: 0.1,
      trust: 0.05,
    });
    const sum =
      MATCH_WEIGHTS.mutualUtility +
      MATCH_WEIGHTS.proximity +
      MATCH_WEIGHTS.oceanAndStyle +
      MATCH_WEIGHTS.chronotype +
      MATCH_WEIGHTS.trust;
    expect(sum).toBeCloseTo(1, 10);
  });
});

describe("mutualUtility", () => {
  it("scores one-way overlap without the 2× bonus", () => {
    // A offers what B needs → aHelpsB = 1/1, bHelpsA = 0 (A needs nothing).
    const result = mutualUtility(["calculus"], [], [], ["calculus"]);
    expect(result.aHelpsB).toBe(1);
    expect(result.bHelpsA).toBe(0);
    expect(result.isMutual).toBe(false);
    // (1 + 0) / 2 = 0.5, no doubling.
    expect(result.score).toBeCloseTo(0.5, 10);
    expect(result.matchedTags).toEqual(["calculus"]);
  });

  it("scores two-way above one-way and keeps grading by coverage", () => {
    // Each side fully covers the other: (1 + 1) / 2 = 1 → ×2 → capped 1.
    const full = mutualUtility(["farming"], ["business"], ["business"], ["farming"]);
    expect(full.isMutual).toBe(true);
    expect(full.score).toBe(1);

    // Half each way: aHelpsB = 1/2 (offers farming, they need farming+seeds),
    // bHelpsA = 1/2 (offers business, we need business+transport) →
    // (0.5 + 0.5) / 2 = 0.5 → 0.5 + 0.5 / 2 = 0.75.
    const half = mutualUtility(
      ["farming"],
      ["business", "transport"],
      ["business"],
      ["farming", "seeds"],
    );
    expect(half.aHelpsB).toBeCloseTo(0.5, 10);
    expect(half.bHelpsA).toBeCloseTo(0.5, 10);
    expect(half.isMutual).toBe(true);
    expect(half.score).toBeCloseTo(0.75, 10);

    // Only a full exchange both ways reaches 1.
    const whole = mutualUtility(["a"], ["x"], ["x"], ["a"]);
    expect(whole.isMutual).toBe(true);
    expect(whole.score).toBe(1);
    expect(mutualUtility(["a"], ["x", "y"], ["x"], ["a"]).score).toBeCloseTo(0.875, 10);
  });

  it("caps partial two-way below one when the average is small", () => {
    // aHelpsB = 1/4 (we offer x; they need x,p,q,r), bHelpsA = 1/2
    // (they offer m; we need m,n) → (0.25+0.5)/2 = 0.375 → 0.5 + 0.375 / 2 = 0.6875.
    const result = mutualUtility(
      ["x"],
      ["m", "n"],
      ["m"],
      ["x", "p", "q", "r"],
    );
    expect(result.aHelpsB).toBeCloseTo(0.25, 10);
    expect(result.bHelpsA).toBeCloseTo(0.5, 10);
    expect(result.isMutual).toBe(true);
    expect(result.score).toBeCloseTo(0.6875, 10);
  });

  it("returns zero when neither side needs anything", () => {
    const result = mutualUtility(["a"], [], ["b"], []);
    expect(result.score).toBe(0);
    expect(result.isMutual).toBe(false);
    expect(result.matchedTags).toEqual([]);
  });

  it("deduplicates matched tags across directions", () => {
    const result = mutualUtility(["tag"], ["tag"], ["tag"], ["tag"]);
    expect(result.matchedTags).toEqual(["tag"]);
  });
});

describe("normalizeBfi10", () => {
  it("maps 1–5 Likert scores to [0,1] and inverts neuroticism", () => {
    const normalized = normalizeBfi10({
      openness: 1,
      conscientiousness: 5,
      extraversion: 3,
      agreeableness: 2,
      neuroticism: 4,
    });
    expect(normalized).not.toBeNull();
    expect(normalized!.openness).toBe(0);
    expect(normalized!.conscientiousness).toBe(1);
    expect(normalized!.extraversion).toBe(0.5);
    expect(normalized!.agreeableness).toBe(0.25);
    // emotional_stability = 1 − toUnit(4) = 1 − 0.75 = 0.25.
    expect(normalized!.emotionalStability).toBeCloseTo(0.25, 10);
  });

  it("rejects out-of-range or non-finite scores (corrupt row → null)", () => {
    expect(normalizeBfi10({ openness: 0, conscientiousness: 3, extraversion: 3, agreeableness: 3, neuroticism: 3 })).toBeNull();
    expect(normalizeBfi10({ openness: 5.1, conscientiousness: 3, extraversion: 3, agreeableness: 3, neuroticism: 3 })).toBeNull();
    expect(normalizeBfi10({ openness: Number.NaN, conscientiousness: 3, extraversion: 3, agreeableness: 3, neuroticism: 3 })).toBeNull();
  });
});

describe("oceanCompatibility", () => {
  it("rewards similarity on C and A", () => {
    const a = traits({ conscientiousness: 1, agreeableness: 1 });
    const b = traits({ conscientiousness: 1, agreeableness: 1 });
    // Everything equal → every similarity 1 → compatibility 1.
    expect(oceanCompatibility(a, b)).toBeCloseTo(1, 10);
  });

  it("allows extraversion complementarity (quiet ↔ outgoing)", () => {
    const quiet = traits({ extraversion: 0, conscientiousness: 1, agreeableness: 1 });
    const outgoing = traits({ extraversion: 1, conscientiousness: 1, agreeableness: 1 });
    // C and A match perfectly; E: sim = 0, comp = 1 − |0+1−1| = 1 → max 1.
    expect(oceanCompatibility(quiet, outgoing)).toBeCloseTo(1, 10);
  });

  it("penalizes disagreeable/unreliable partners more than neutral", () => {
    const me = traits({ conscientiousness: 1, agreeableness: 1 });
    const flaky = traits({ conscientiousness: 0, agreeableness: 0 });
    const neutral = traits();
    expect(oceanCompatibility(me, flaky)).toBeLessThan(oceanCompatibility(me, neutral));
  });
});

describe("oceanAndStyle", () => {
  it("averages personality and style halves", () => {
    const same = traits();
    // Personality identical → 1; both comm null → style 0.5 → (1 + .5)/2.
    expect(oceanAndStyle(same, same, null, null)).toBeCloseTo(0.75, 10);
    // Missing personality → 0.5 neutral; identical vectors → 1 → 0.75.
    expect(oceanAndStyle(null, null, [0, 0, 0, 0], [0, 0, 0, 0])).toBeCloseTo(0.75, 10);
    // Both missing → pure neutral.
    expect(oceanAndStyle(null, null, null, null)).toBeCloseTo(0.5, 10);
  });
});

describe("chronotypeOverlap", () => {
  const histogram = (peak: number): number[] =>
    Array.from({ length: 24 }, (_, hour) => (hour === peak ? 10 : 0));

  it("returns 1 for identical distributions and 0 for disjoint ones", () => {
    expect(chronotypeOverlap(histogram(9), histogram(9))).toBeCloseTo(1, 10);
    // Disjoint unit vectors: dot = 0 → cosine 0.
    expect(chronotypeOverlap(histogram(9), histogram(22))).toBe(0);
  });

  it("falls back to neutral 0.5 for missing or empty histograms", () => {
    expect(chronotypeOverlap(null, histogram(9))).toBe(0.5);
    expect(chronotypeOverlap(new Array(24).fill(0), new Array(24).fill(0))).toBe(0.5);
    expect(chronotypeOverlap([1, 2, 3], [1, 2, 3])).toBe(0.5); // wrong length
  });
});

describe("proximityScore", () => {
  it("scores same cell as 1 and decays with grid distance", () => {
    expect(proximityScore(0)).toBe(1);
    expect(proximityScore(1)).toBeCloseTo(0.5, 10);
    expect(proximityScore(3)).toBeCloseTo(0.25, 10);
  });

  it("awards zero for unknown or invalid distance", () => {
    expect(proximityScore(null)).toBe(0);
    expect(proximityScore(Number.NaN)).toBe(0);
    expect(proximityScore(-1)).toBe(0);
  });
});

describe("trustComponent", () => {
  it("clamps into [0,1] and treats missing as neutral", () => {
    expect(trustComponent(0.8)).toBe(0.8);
    expect(trustComponent(1.5)).toBe(1);
    expect(trustComponent(-0.2)).toBe(0);
    expect(trustComponent(null)).toBe(0.5);
    expect(trustComponent(undefined)).toBe(0.5);
    expect(trustComponent(Number.POSITIVE_INFINITY)).toBe(0.5);
  });
});

describe("computeMatchScore", () => {
  it("computes the exact weighted sum from the breakdown", () => {
    const result = computeMatchScore({
      ...baseInputs,
      myOffers: ["calculus"],
      theirNeeds: ["calculus"],
      myH3Res8: "887a6e42ddfffff",
      theirH3Res8: "887a6e42ddfffff",
      h3GridDistance: 0,
      myTrust: 1,
      theirTrust: 1,
    });
    const { breakdown } = result;
    // Utility one-way full = 0.5; proximity same cell = 1; OCEAN+style
    // neutral = 0.5; chronotype neutral = 0.5; trust = 1.
    const expected =
      0.45 * 0.5 +
      0.25 * 1 +
      0.15 * 0.5 +
      0.1 * 0.5 +
      0.05 * 1;
    expect(result.score).toBeCloseTo(expected, 10);
    expect(breakdown.mutualUtility).toBeCloseTo(0.5, 10);
    expect(breakdown.proximity).toBe(1);
    expect(result.isMutual).toBe(false);
    expect(result.matchedTags).toEqual(["calculus"]);
  });

  it("is deterministic — identical inputs produce identical output", () => {
    const inputs: MatchInputs = {
      ...baseInputs,
      myOffers: ["farming"],
      theirOffers: ["business"],
      myNeeds: ["business"],
      theirNeeds: ["farming"],
      myCommVector: [0.4, 0.1, 0.6, 0.8],
      theirCommVector: [0.5, 0.2, 0.5, 0.7],
      myHourlyActivity: Array.from({ length: 24 }, (_, i) => (i === 9 ? 5 : 0)),
      theirHourlyActivity: Array.from({ length: 24 }, (_, i) => (i === 9 ? 5 : 0)),
    };
    const first = computeMatchScore(inputs);
    const second = computeMatchScore(inputs);
    expect(second).toEqual(first);
    expect(first.isMutual).toBe(true);
    expect(first.score).toBeGreaterThan(0.45); // mutual utility alone dominates
  });

  it("treats a full neutral profile as mid-range, never zero", () => {
    const result = computeMatchScore(baseInputs);
    // Everything neutral 0.5 except proximity 0 (no geo) and utility 0:
    // 0.45·0 + 0.25·0 + 0.15·0.5 + 0.10·0.5 + 0.05·0.5 = 0.15.
    expect(result.score).toBeCloseTo(0.15, 10);
    expect(result.breakdown.proximity).toBe(0);
    expect(result.breakdown.oceanAndStyle).toBe(0.5);
    expect(result.breakdown.chronotype).toBe(0.5);
  });

  it("never lets missing proximity read as 'nearby'", () => {
    const withGeo = computeMatchScore({
      ...baseInputs,
      myH3Res8: "887a6e42ddfffff",
      theirH3Res8: "887a6e42ddfffff",
      h3GridDistance: 2,
    });
    const withoutGeo = computeMatchScore(baseInputs);
    expect(withoutGeo.breakdown.proximity).toBe(0);
    expect(withGeo.breakdown.proximity).toBeCloseTo(1 / 3, 10);
    expect(withGeo.score).toBeGreaterThan(withoutGeo.score);
  });
});

describe("explainMatch", () => {
  it("explains mutual matches with the shared tags", () => {
    const result = computeMatchScore({
      ...baseInputs,
      myOffers: ["farming"],
      myNeeds: ["business"],
      theirOffers: ["business"],
      theirNeeds: ["farming"],
    });
    const reasons = explainMatch(result, "Amina");
    expect(reasons[0]).toContain("Two-way fit");
    expect(reasons[0]).toContain("Amina");
    expect(reasons[0]).toContain("farming");
  });

  it("adds proximity and personality lines only with real evidence", () => {
    const result = computeMatchScore({
      ...baseInputs,
      myOffers: ["calculus"],
      theirNeeds: ["calculus"],
      myH3Res8: "887a6e42ddfffff",
      theirH3Res8: "887a6e42ddfffff",
      h3GridDistance: 1,
      myOcean: traits(),
      theirOcean: traits(),
      myCommVector: [0.5, 0.5, 0.5, 0.5],
      theirCommVector: [0.5, 0.5, 0.5, 0.5],
    });
    const reasons = explainMatch(result, "Sarah");
    expect(reasons.some((line) => /close to you|your area/.test(line))).toBe(true);
    expect(reasons.some((line) => line.includes("personality"))).toBe(true);
  });

  it("falls back to the honest aggregate line when nothing qualifies", () => {
    const result = computeMatchScore(baseInputs);
    const reasons = explainMatch(result, "Member");
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/^Ranked \d+% by profile signals$/);
  });
});

describe("matching accuracy", () => {
  it("treats hyphenated and underscored tags as one topic", () => {
    expect(canonicalTag("web-design")).toBe(canonicalTag("web_design"));
    expect(tagVariants(["web_design"])).toContain("web-design");
  });

  it("gives the same district a proximity floor and never shows map jargon", () => {
    const base = {
      myOffers: [], myNeeds: [], theirOffers: [], theirNeeds: [],
      myOcean: null, theirOcean: null, myCommVector: null, theirCommVector: null,
      myHourlyActivity: null, theirHourlyActivity: null,
      myH3Res8: "a", theirH3Res8: "b", h3GridDistance: 12, myTrust: 0.5, theirTrust: 0.5,
    };
    expect(computeMatchScore({ ...base, sameRegion: false }).breakdown.proximity).toBeLessThan(0.1);
    const near = computeMatchScore({ ...base, sameRegion: true });
    expect(near.breakdown.proximity).toBe(0.25);
    expect(explainMatch(near, "A").join(" ")).toBe("In your area");
  });
});
