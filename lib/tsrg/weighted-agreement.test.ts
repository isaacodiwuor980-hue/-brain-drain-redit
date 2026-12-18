import { describe, expect, it } from "vitest";
import { estimateWeightedAgreement, type AgreementVote } from "./weighted-agreement";

let voterSequence = 0;
const vote = (
  direction: AgreementVote["direction"],
  tier: AgreementVote["tier"],
  trust = 1,
  voterId = `voter-${++voterSequence}`,
): AgreementVote => ({ voterId, direction, tier, trust });

describe("TSRG weighted agreement arithmetic", () => {
  it("uses the product tier scale and total distinct-voter evidence mass", () => {
    const votes = [
      vote("agree", "life"),
      vote("agree", "life"),
      ...Array.from({ length: 3 }, () => vote("agree", "house")),
      vote("disagree", "life"),
      vote("disagree", "house"),
      vote("disagree", "house"),
    ];
    const result = estimateWeightedAgreement(votes)!;
    const expectedPositive = 2 + 3 * (2 / 3);
    const expectedNegative = 1 + 2 * (2 / 3);
    const expectedTotal = expectedPositive + expectedNegative;
    expect(result.positiveWeight).toBeCloseTo(expectedPositive, 10);
    expect(result.negativeWeight).toBeCloseTo(expectedNegative, 10);
    expect(result.voteCount).toBe(8);
    expect(result.weightedShare).toBeCloseTo(expectedPositive / expectedTotal, 10);
    expect(result.evidenceMass).toBeCloseTo(expectedTotal, 10);
    expect(result.lowerBound).toBeGreaterThanOrEqual(0);
    expect(result.lowerBound).toBeLessThanOrEqual(result.weightedShare);
    expect(result.wilsonAdjustedShare).toBeGreaterThanOrEqual(0);
    expect(result.wilsonAdjustedShare).toBeLessThanOrEqual(1);
  });

  it("treats Mouth as zero-weight participation, not agreement evidence", () => {
    const lifeOnly = estimateWeightedAgreement([vote("agree", "life")])!;
    const lifeWithMouth = estimateWeightedAgreement([
      vote("agree", "life"),
      ...Array.from({ length: 4 }, () => vote("disagree", "mouth")),
    ])!;
    expect(estimateWeightedAgreement([vote("agree", "mouth")])).toBeNull();
    expect(estimateWeightedAgreement(Array.from({ length: 4 }, () => vote("agree", "mouth")))).toBeNull();
    expect(lifeWithMouth.positiveWeight).toBeCloseTo(lifeOnly.positiveWeight);
    expect(lifeWithMouth.negativeWeight).toBe(0);
    expect(lifeWithMouth.weightedShare).toBeCloseTo(lifeOnly.weightedShare);
    expect(lifeWithMouth.evidenceMass).toBeCloseTo(lifeOnly.evidenceMass);
    expect(lifeWithMouth.lowerBound).toBeCloseTo(lifeOnly.lowerBound);
    expect(lifeWithMouth.voteCount).toBe(5);
  });

  it("uses a symmetric Wilson-adjusted center with a neutral cold-start baseline", () => {
    const positive = estimateWeightedAgreement([vote("agree", "life")])!;
    const negative = estimateWeightedAgreement([vote("disagree", "life")])!;
    const balanced = estimateWeightedAgreement([
      vote("agree", "life"),
      vote("disagree", "life"),
    ])!;

    expect(positive.wilsonAdjustedShare).toBeCloseTo(0.6032716457369465, 12);
    expect(negative.wilsonAdjustedShare).toBeCloseTo(0.39672835426305353, 12);
    expect(positive.wilsonAdjustedShare).toBeGreaterThan(0.5);
    expect(negative.wilsonAdjustedShare).toBeLessThan(0.5);
    expect(positive.wilsonAdjustedShare + negative.wilsonAdjustedShare).toBeCloseTo(1, 12);
    expect(balanced.wilsonAdjustedShare).toBeCloseTo(0.5, 12);
    expect(estimateWeightedAgreement([])).toBeNull();
  });

  it("moves the Wilson-adjusted center toward neutral when evidence is dampened", () => {
    const normal = estimateWeightedAgreement([vote("agree", "life")])!;
    const damped = estimateWeightedAgreement([vote("agree", "life")], 0.2)!;
    expect(damped.wilsonAdjustedShare).toBeGreaterThan(0.5);
    expect(damped.wilsonAdjustedShare).toBeLessThan(normal.wilsonAdjustedShare);
  });

  it("shrinks weighted evidence mass without inflating the share when dampened", () => {
    const votes = [vote("agree", "life"), vote("disagree", "lunch")];
    const normal = estimateWeightedAgreement(votes)!;
    const damped = estimateWeightedAgreement(votes, 0.2)!;
    expect(normal.weightedShare).toBeCloseTo(0.75);
    expect(damped.weightedShare).toBeCloseTo(normal.weightedShare);
    expect(damped.evidenceMass).toBeCloseTo(normal.evidenceMass * 0.2);
    expect(damped.lowerBound).toBeLessThan(normal.lowerBound);
  });

  it("handles empty, all-positive, all-negative and trust-weighted votes", () => {
    expect(estimateWeightedAgreement([])).toBeNull();
    expect(estimateWeightedAgreement([vote("agree", "mouth")])).toBeNull();
    expect(estimateWeightedAgreement([vote("disagree", "lunch")])!.lowerBound).toBeCloseTo(0);
    const all = estimateWeightedAgreement([vote("agree", "life", 0.1)])!;
    expect(all.positiveWeight).toBeCloseTo(0.1);
    expect(all.weightedShare).toBe(1);
    expect(all.evidenceMass).toBeCloseTo(0.1);
    expect(all.lowerBound).toBeGreaterThan(0);
  });

  it("rejects invalid votes, duplicate voter identities and factors", () => {
    for (const factor of [0, -1, 1.1, NaN, Infinity, Number.MIN_VALUE]) {
      expect(() => estimateWeightedAgreement([vote("agree", "lunch")], factor)).toThrow(RangeError);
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

  it("does not reward additional disagreement, including zero-weight Mouth reactions", () => {
    for (const positiveTier of ["lunch", "house", "life"] as const) {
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


  it("does not lower agreement when a stronger independent agreeing vote is added", () => {
    const fourLunchVotes = Array.from({ length: 4 }, () => vote("agree", "lunch"));
    const before = estimateWeightedAgreement(fourLunchVotes)!;
    const after = estimateWeightedAgreement([...fourLunchVotes, vote("agree", "life")])!;

    expect(before.evidenceMass).toBeCloseTo(4 / 3, 10);
    expect(before.lowerBound).toBeCloseTo(0.2576522724930434, 10);
    expect(after.evidenceMass).toBeGreaterThan(before.evidenceMass);
    expect(after.lowerBound).toBeGreaterThan(before.lowerBound);
  });

  it("is directionally monotonic for added positive and negative weighted mass across 10,000 synthetic cases", () => {
    let seed = 913;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };

    for (let index = 0; index < 10_000; index++) {
      const positiveTrust = 0.1 + random() * 0.9;
      const negativeTrust = 0.1 + random() * 0.9;
      const addedTrust = 0.1 + random() * 0.9;
      const dampening = 0.1 + random() * 0.9;
      const baseVotes = [
        vote("agree", "life", positiveTrust, `up-${index}`),
        vote("disagree", "life", negativeTrust, `down-${index}`),
      ];

      const before = estimateWeightedAgreement(baseVotes, dampening)!;
      const afterAgreement = estimateWeightedAgreement([
        ...baseVotes,
        vote("agree", "life", addedTrust, `extra-up-${index}`),
      ], dampening)!;
      const afterDisagreement = estimateWeightedAgreement([
        ...baseVotes,
        vote("disagree", "life", addedTrust, `extra-down-${index}`),
      ], dampening)!;

      expect(afterAgreement.lowerBound).toBeGreaterThanOrEqual(before.lowerBound - 1e-12);
      expect(afterDisagreement.lowerBound).toBeLessThanOrEqual(before.lowerBound + 1e-12);
      expect(afterAgreement.wilsonAdjustedShare).toBeGreaterThanOrEqual(before.wilsonAdjustedShare - 1e-12);
      expect(afterDisagreement.wilsonAdjustedShare).toBeLessThanOrEqual(before.wilsonAdjustedShare + 1e-12);
    }
  });

  it("does not let a single high-tier position outweigh sustained lower-tier dissent", () => {
    const votes = [
      vote("agree", "life", 1, "minority-expert-1"),
      ...Array.from({ length: 99 }, (_, index) => vote("disagree", "lunch", 1, `other-${index}`)),
    ];
    const estimate = estimateWeightedAgreement(votes)!;
    expect(estimate.weightedShare).toBeCloseTo(1 / 34);
    expect(estimate.lowerBound).toBeLessThan(0.05);
    expect(estimate.voteCount).toBe(100);
  });
});
