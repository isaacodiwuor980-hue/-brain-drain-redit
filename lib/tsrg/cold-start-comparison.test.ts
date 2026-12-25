/**
 * Pre-registered offline comparison across cold-start, small-group, correlated
 * and high-volume scenarios specified in TSRG_PARALLEL_QA_AUDIT_2026-12-16.md.
 *
 * Documents why `wilsonAdjustedShare` resolves the cold-start 1-Life < 0-evidence
 * inversion present in raw `lowerBound` while preserving strict tier monotonicity.
 */
import { describe, expect, it } from "vitest";
import { estimateWeightedAgreement, type AgreementVote } from "./weighted-agreement";
import { wilsonPriorCandidateV3 } from "./wilson-prior-candidate";
import { toFixed } from "./index";

function votes(specs: Array<[string, "agree" | "disagree", AgreementVote["tier"], number?]>): AgreementVote[] {
  return specs.map(([voterId, direction, tier, trust = 1]) => ({ voterId, direction, tier, trust }));
}

describe("pre-registered weighted-agreement cold-start comparison", () => {
  it("eliminates the 1-Life < neutral 0-evidence inversion while staying symmetric around 0.5", () => {
    // 0 evidence & Mouth-only -> null (ranker neutral prior = 0.5).
    expect(estimateWeightedAgreement([])).toBeNull();
    expect(estimateWeightedAgreement(votes([["v1", "agree", "mouth"], ["v2", "disagree", "mouth"]]))).toBeNull();

    const oneLunchUp = estimateWeightedAgreement(votes([["v1", "agree", "lunch"]]))!;
    const oneHouseUp = estimateWeightedAgreement(votes([["v1", "agree", "house"]]))!;
    const oneLifeUp = estimateWeightedAgreement(votes([["v1", "agree", "life"]]))!;

    const oneLunchDown = estimateWeightedAgreement(votes([["v1", "disagree", "lunch"]]))!;
    const oneHouseDown = estimateWeightedAgreement(votes([["v1", "disagree", "house"]]))!;
    const oneLifeDown = estimateWeightedAgreement(votes([["v1", "disagree", "life"]]))!;

    // Raw lowerBound inverted cold-start (single Life agree scored ~0.20 < neutral 0.5!).
    expect(oneLifeUp.lowerBound).toBeLessThan(0.5);

    // Symmetric wilsonAdjustedShare orders strictly:
    // 1 Life down < 1 House down < 1 Lunch down < 0.5 < 1 Lunch up < 1 House up < 1 Life up.
    expect(oneLifeDown.wilsonAdjustedShare).toBeLessThan(oneHouseDown.wilsonAdjustedShare);
    expect(oneHouseDown.wilsonAdjustedShare).toBeLessThan(oneLunchDown.wilsonAdjustedShare);
    expect(oneLunchDown.wilsonAdjustedShare).toBeLessThan(0.5);
    expect(oneLunchUp.wilsonAdjustedShare).toBeGreaterThan(0.5);
    expect(oneHouseUp.wilsonAdjustedShare).toBeGreaterThan(oneLunchUp.wilsonAdjustedShare);
    expect(oneLifeUp.wilsonAdjustedShare).toBeGreaterThan(oneHouseUp.wilsonAdjustedShare);

    // Exact mirror symmetry around 0.5.
    expect(oneLifeUp.wilsonAdjustedShare + oneLifeDown.wilsonAdjustedShare).toBeCloseTo(1, 12);
    expect(oneHouseUp.wilsonAdjustedShare + oneHouseDown.wilsonAdjustedShare).toBeCloseTo(1, 12);
    expect(oneLunchUp.wilsonAdjustedShare + oneLunchDown.wilsonAdjustedShare).toBeCloseTo(1, 12);
  });

  it("ranks many independent strong supporters above single-mass or heavily dampened correlated voters", () => {
    const singleLife = estimateWeightedAgreement(votes([["v1", "agree", "life"]]), 1)!;
    const dampenedBrigade = estimateWeightedAgreement(
      votes([["v1", "agree", "life"], ["v2", "agree", "life"], ["v3", "agree", "life"]]),
      0.25,
    )!;
    const independentGroup = estimateWeightedAgreement(
      Array.from({ length: 12 }, (_, idx) => ({
        voterId: `ind-${idx}`,
        direction: "agree" as const,
        tier: "life" as const,
        trust: 1,
      })),
      1,
    )!;

    expect(dampenedBrigade.wilsonAdjustedShare).toBeLessThan(independentGroup.wilsonAdjustedShare);
    expect(singleLife.wilsonAdjustedShare).toBeLessThan(independentGroup.wilsonAdjustedShare);

    // High-volume strong consensus still beats small unanimous noise under both lowerBound and V3.
    const smallUnanimous = wilsonPriorCandidateV3(toFixed(2), 0n);
    const largeConsensus = wilsonPriorCandidateV3(toFixed(40), toFixed(2));
    expect(largeConsensus).toBeGreaterThan(smallUnanimous);
  });
});
