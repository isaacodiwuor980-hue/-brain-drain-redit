import { describe, expect, it } from "vitest";
import { estimateWeightedAgreement, type AgreementVote } from "./weighted-agreement";

let voterSequence = 0;
const vote = (
  direction: AgreementVote["direction"],
  tier: AgreementVote["tier"],
  trust = 1,
  voterId = `voter-${++voterSequence}`,
): AgreementVote => ({ voterId, direction, tier, trust });

describe("isolated weighted agreement arithmetic", () => {
  it("matches the tier-weighted share while using effective distinct-voter volume", () => {
    const votes = [
      vote("agree", "life"),
      vote("agree", "life"),
      ...Array.from({ length: 3 }, () => vote("agree", "house")),
      vote("disagree", "life"),
      vote("disagree", "house"),
      vote("disagree", "house"),
    ];
    const result = estimateWeightedAgreement(votes)!;
    const expectedEffectiveSize = (27 * 27) / 93;
    expect(result).toMatchObject({ positiveWeight: 17, negativeWeight: 10, voteCount: 8 });
    expect(result.weightedShare).toBeCloseTo(17 / 27, 10);
    expect(result.effectiveSampleSize).toBeCloseTo(expectedEffectiveSize, 10);
    expect(result.lowerBound * 100).toBeCloseTo(30.6790, 3);
  });

  it("does not count one Life vote as four independent voters", () => {
    const oneLife = estimateWeightedAgreement([vote("agree", "life")])!;
    const fourMouth = estimateWeightedAgreement(
      Array.from({ length: 4 }, () => vote("agree", "mouth")),
    )!;
    expect(oneLife.weightedShare).toBe(1);
    expect(fourMouth.weightedShare).toBe(1);
    expect(oneLife.effectiveSampleSize).toBeCloseTo(1);
    expect(fourMouth.effectiveSampleSize).toBeCloseTo(4);
    expect(fourMouth.lowerBound).toBeGreaterThan(oneLife.lowerBound);
  });

  it("shrinks effective sample size without inflating the share when dampened", () => {
    const votes = [vote("agree", "life"), vote("disagree", "mouth")];
    const normal = estimateWeightedAgreement(votes)!;
    const damped = estimateWeightedAgreement(votes, 0.2)!;
    expect(damped.weightedShare).toBeCloseTo(0.8);
    expect(damped.effectiveSampleSize).toBeCloseTo(normal.effectiveSampleSize * 0.2);
    expect(damped.lowerBound).toBeLessThan(normal.lowerBound);
  });

  it("handles empty, all-positive, all-negative and trust-weighted votes", () => {
    expect(estimateWeightedAgreement([])).toBeNull();
    expect(estimateWeightedAgreement([vote("disagree", "mouth")])!.lowerBound).toBeCloseTo(0);
    const all = estimateWeightedAgreement([vote("agree", "life", 0.1)])!;
    expect(all.positiveWeight).toBeCloseTo(0.4);
    expect(all.weightedShare).toBe(1);
    expect(all.effectiveSampleSize).toBeCloseTo(1);
    expect(all.lowerBound).toBeGreaterThan(0);
  });

  it("rejects invalid votes, duplicate voter identities and factors", () => {
    for (const factor of [0, -1, 1.1, NaN, Infinity, Number.MIN_VALUE]) {
      expect(() => estimateWeightedAgreement([vote("agree", "mouth")], factor)).toThrow(RangeError);
    }
    for (const trust of [0, 0.09, 1.1, NaN, Infinity]) {
      expect(() => estimateWeightedAgreement([vote("agree", "life", trust)])).toThrow(RangeError);
    }
    const duplicate = [vote("agree", "life", 1, "same-user"), vote("disagree", "mouth", 1, "same-user")];
    expect(() => estimateWeightedAgreement(duplicate)).toThrow(RangeError);
    expect(() => estimateWeightedAgreement([{ direction: "agree", tier: "fake", trust: 1, voterId: "a" } as unknown as AgreementVote])).toThrow(RangeError);
    expect(() => estimateWeightedAgreement([{ direction: "fake", tier: "life", trust: 1, voterId: "a" } as unknown as AgreementVote])).toThrow(RangeError);
  });

  it("increases the lower-bound heuristic with repeated independent agreement", () => {
    const single = estimateWeightedAgreement([vote("agree", "life")])!;
    const many = estimateWeightedAgreement(Array.from({ length: 50 }, () => vote("agree", "life")))!;
    expect(many.lowerBound).toBeGreaterThan(single.lowerBound);
  });

  it("does not reward additional disagreement, including low-weight dissent", () => {
    for (const positiveTier of ["mouth", "lunch", "house", "life"] as const) {
      for (const trust of [0.1, 0.25, 0.5, 1]) {
        const initial = estimateWeightedAgreement([vote("agree", positiveTier, trust)])!;
        for (const dissentTier of ["mouth", "lunch", "house", "life"] as const) {
          const updated = estimateWeightedAgreement([
            vote("agree", positiveTier, trust),
            vote("disagree", dissentTier, trust),
          ])!;
          expect(updated.lowerBound).toBeLessThanOrEqual(initial.lowerBound + 1e-12);
        }
      }
    }
  });

  it("does not turn a high-confidence minority into an automatic truth verdict", () => {
    const votes = [
      vote("agree", "life", 1, "minority-expert-1"),
      ...Array.from({ length: 99 }, (_, index) => vote("disagree", "mouth", 1, `other-${index}`)),
    ];
    const estimate = estimateWeightedAgreement(votes)!;
    expect(estimate.weightedShare).toBeCloseTo(4 / 103);
    expect(estimate.lowerBound).toBeLessThan(0.05);
    expect(estimate.voteCount).toBe(100);
  });
});
