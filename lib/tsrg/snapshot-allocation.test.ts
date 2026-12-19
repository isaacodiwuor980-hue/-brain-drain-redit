import { describe, expect, it } from "vitest";
import { allocateSnapshot, calculateSnapshotQuotas, interleaveSnapshot, type TsrgBucket } from "./snapshot-allocation";

const emptyPools = () => ({ top: [], rising: [], fairness: [], discovery: [] });

describe("TSRG snapshot allocation", () => {
  it("calculates deterministic whole-snapshot 70/15/10/5 quotas", () => {
    expect(calculateSnapshotQuotas(100)).toEqual({ top: 70, rising: 15, fairness: 10, discovery: 5 });
    expect(calculateSnapshotQuotas(80)).toEqual({ top: 56, rising: 12, fairness: 8, discovery: 4 });
    expect(calculateSnapshotQuotas(10)).toEqual({ top: 7, rising: 2, fairness: 1, discovery: 0 });
    expect(calculateSnapshotQuotas(3)).toEqual({ top: 2, rising: 1, fairness: 0, discovery: 0 });
  });

  it("assigns duplicate IDs to the first eligible pool only", () => {
    const pools = {
      top: [{ id: "same" }, { id: "top-2" }],
      rising: [{ id: "same" }, { id: "rise-1" }],
      fairness: [{ id: "fair-1" }],
      discovery: [{ id: "discover-1" }],
    };
    const rows = allocateSnapshot(pools, 5);
    expect(rows.map(row => row.candidate.id)).toEqual(["same", "top-2", "rise-1", "fair-1", "discover-1"]);
    expect(rows.filter(row => row.candidate.id === "same")).toHaveLength(1);
    expect(rows[0].bucket).toBe("top");
  });

  it("redistributes unavailable pool quotas without duplicating or inventing candidates", () => {
    const pools = {
      top: [{ id: "t1" }, { id: "t2" }, { id: "t3" }, { id: "t4" }],
      rising: [],
      fairness: [{ id: "f1" }, { id: "f2" }],
      discovery: [{ id: "d1" }],
    };
    const rows = allocateSnapshot(pools, 7);
    expect(rows).toHaveLength(7);
    expect(new Set(rows.map(row => row.candidate.id)).size).toBe(7);
    expect(rows.map(row => row.candidate.id)).toEqual(["t1", "t2", "t3", "t4", "f1", "f2", "d1"]);
  });

  it("returns a truthful short snapshot when eligible pools are scarce", () => {
    const pools = { ...emptyPools(), top: [{ id: "one" }] };
    expect(allocateSnapshot(pools, 20).map(row => row.candidate.id)).toEqual(["one"]);
  });

  it("rejects invalid sizes and malformed candidates", () => {
    expect(() => calculateSnapshotQuotas(-1)).toThrow(RangeError);
    expect(() => calculateSnapshotQuotas(1.2)).toThrow(RangeError);
    const pools = { ...emptyPools(), top: [{ id: "" }] };
    expect(() => allocateSnapshot(pools, 1)).toThrow(RangeError);
  });

  it("keeps all assigned positions contiguous and deterministic", () => {
    const buckets: TsrgBucket[] = ["top", "rising", "fairness", "discovery"];
    const pools = Object.fromEntries(buckets.map(bucket => [bucket, Array.from({ length: 10 }, (_, i) => ({ id: bucket + i }))])) as Record<TsrgBucket, {id:string}[]>;
    const a = allocateSnapshot(pools, 17);
    const b = allocateSnapshot(pools, 17);
    expect(a).toEqual(b);
    expect(a.map(row => row.position)).toEqual(Array.from({ length: 17 }, (_, i) => i));
  });

  it("interleaves snapshot buckets smoothly so page 1 includes non-top pools", () => {
    const pools = {
      top: Array.from({ length: 70 }, (_, i) => ({ id: `t-${i}` })),
      rising: Array.from({ length: 15 }, (_, i) => ({ id: `r-${i}` })),
      fairness: Array.from({ length: 10 }, (_, i) => ({ id: `f-${i}` })),
      discovery: Array.from({ length: 5 }, (_, i) => ({ id: `d-${i}` })),
    };
    const grouped = allocateSnapshot(pools, 100);
    const mixed = interleaveSnapshot(grouped);
    expect(mixed).toHaveLength(100);
    expect(mixed.map(r => r.position)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(new Set(mixed.map(r => r.candidate.id)).size).toBe(100);
    // Intra-bucket order is preserved
    const topOrder = mixed.filter(r => r.bucket === "top").map(r => r.candidate.id);
    expect(topOrder).toEqual(pools.top.map(r => r.id));
    // Page 1 (first 20 slots) has proportional representation across all 4 buckets
    const page1 = mixed.slice(0, 20).reduce<Record<string, number>>((acc, r) => {
      acc[r.bucket] = (acc[r.bucket] ?? 0) + 1;
      return acc;
    }, {});
    expect(page1.top).toBe(14);
    expect(page1.rising).toBe(3);
    expect(page1.fairness).toBe(2);
    expect(page1.discovery).toBe(1);
  });
});
