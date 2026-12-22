import { describe, expect, it } from "vitest";
import { runSimulation } from "../../scripts/test/tsrg-simulation";

describe("20,000-user offline feed simulation", () => {
  it("keeps output valid, deterministic in aggregate, diverse, and group exposure balanced", () => {
    const result = runSimulation(20_000);

    expect(result.users).toBe(20_000);
    expect(result.candidatesPerUser).toBe(80);
    expect(result.slots).toBe(10);
    expect(result.errors).toBe(0);
    expect(result.observations).toBe(200_000);
    expect(result.coldUsers).toBe(10_000);
    expect(result.matureUsers).toBe(10_000);
    expect(result.coldMeanDistinctTopics).toBeGreaterThanOrEqual(3);
    expect(result.matureMeanDistinctTopics).toBeGreaterThanOrEqual(3);

    const [groupA, groupB] = result.exposureBySyntheticGroup;
    const exposureImbalance = Math.abs(groupA - groupB) / result.observations;
    expect(exposureImbalance).toBeLessThan(0.01);

    expect(result.meanSyntheticQuality).toBeGreaterThan(result.chronologicalSyntheticQuality);
    expect(result.meanSyntheticRelevance).toBeGreaterThan(result.chronologicalSyntheticRelevance);
    expect(result.latencyMs.p50).toBeGreaterThanOrEqual(0);
    expect(result.latencyMs.p95).toBeGreaterThanOrEqual(result.latencyMs.p50!);
    expect(result.latencyMs.p99).toBeGreaterThanOrEqual(result.latencyMs.p95!);
    expect(result.illustrativeAgreementShare).toBeCloseTo(0.8, 10);
  });

  it("rejects unsafe simulation sizes", () => {
    for (const users of [NaN, 1, 1.5, 100_001]) {
      expect(() => runSimulation(users)).toThrow(RangeError);
    }
  });
});
