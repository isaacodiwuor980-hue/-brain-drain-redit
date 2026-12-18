import { describe, expect, it } from "vitest";
import {
  allocateTsrgQuotas,
  allocateTsrgWindow,
  type TsrgAllocationCandidate,
  type TsrgAllocationOptions,
} from "./live-allocation-v1";

function makeCandidate(
  index: number,
  overrides: Partial<TsrgAllocationCandidate> = {},
): TsrgAllocationCandidate {
  return {
    id: `post-${index}`,
    authorId: `author-${index}`,
    topicId: `topic-${index}`,
    qualityScore: 0.8,
    topScore: 0.7,
    risingScore: 0.6,
    fairnessScore: 0.5,
    fairnessQualified: true,
    discoveryScore: 0.4,
    discoveryQualified: true,
    eligible: true,
    ...overrides,
  };
}

function options(overrides: Partial<TsrgAllocationOptions> = {}): TsrgAllocationOptions {
  return {
    windowSize: 80,
    seed: 12345,
    minQuality: 0.2,
    maxPerAuthor: 4,
    maxPerTopic: 24,
    ...overrides,
  };
}

function counts(result: ReturnType<typeof allocateTsrgWindow>) {
  return Object.fromEntries(
    Object.entries(result.buckets).map(([bucket, value]) => [bucket, value.selected]),
  );
}

describe("TSRG deterministic snapshot allocation v1", () => {
  it("allocates the exact 70/15/10/5 target for an 80-item window", () => {
    const result = allocateTsrgWindow(
      Array.from({ length: 120 }, (_, index) => makeCandidate(index)),
      options(),
    );

    expect(counts(result)).toEqual({ top: 56, rising: 12, fairness: 8, discovery: 4 });
    expect(result.items).toHaveLength(80);
    expect(result.unfilled).toBe(0);
    expect(new Set(result.items.map(item => item.candidate.id)).size).toBe(80);
    expect(result.items.map(item => item.position)).toEqual(Array.from({ length: 80 }, (_, i) => i));
  });

  it("uses deterministic largest-remainder rounding for small windows", () => {
    expect(allocateTsrgQuotas(20)).toEqual({ top: 14, rising: 3, fairness: 2, discovery: 1 });
    expect(allocateTsrgQuotas(5)).toEqual({ top: 4, rising: 1, fairness: 0, discovery: 0 });
    expect(allocateTsrgQuotas(0)).toEqual({ top: 0, rising: 0, fairness: 0, discovery: 0 });
  });

  it("redistributes scarce fairness and discovery quotas across remaining eligible pools", () => {
    const candidates = Array.from({ length: 100 }, (_, index) =>
      makeCandidate(index, {
        fairnessQualified: false,
        fairnessScore: null,
        discoveryQualified: false,
        discoveryScore: null,
      }),
    );
    const result = allocateTsrgWindow(candidates, options());

    expect(result.items).toHaveLength(80);
    expect(counts(result)).toEqual({ top: 66, rising: 14, fairness: 0, discovery: 0 });
    expect(result.buckets.fairness.redistributedOut).toBe(8);
    expect(result.buckets.discovery.redistributedOut).toBe(4);
    expect(result.buckets.top.redistributedIn).toBe(10);
    expect(result.buckets.rising.redistributedIn).toBe(2);
  });

  it("does not fabricate inventory when all eligible pools are exhausted", () => {
    const candidates = Array.from({ length: 10 }, (_, index) =>
      makeCandidate(index, {
        risingScore: null,
        fairnessQualified: false,
        fairnessScore: null,
        discoveryQualified: false,
        discoveryScore: null,
      }),
    );
    const result = allocateTsrgWindow(candidates, options({ windowSize: 20 }));

    expect(result.items).toHaveLength(10);
    expect(result.unfilled).toBe(10);
    expect(result.buckets.top.selected).toBe(10);
  });

  it("enforces author and topic caps across the entire snapshot", () => {
    const sameAuthor = Array.from({ length: 30 }, (_, index) =>
      makeCandidate(index, { authorId: "one-author" }),
    );
    const authorResult = allocateTsrgWindow(
      sameAuthor,
      options({ windowSize: 10, maxPerAuthor: 2 }),
    );
    expect(authorResult.items).toHaveLength(2);
    expect(authorResult.unfilled).toBe(8);

    const sameTopic = Array.from({ length: 30 }, (_, index) =>
      makeCandidate(index, { topicId: "one-topic" }),
    );
    const topicResult = allocateTsrgWindow(
      sameTopic,
      options({ windowSize: 10, maxPerTopic: 3 }),
    );
    expect(topicResult.items).toHaveLength(3);
    expect(topicResult.unfilled).toBe(7);
  });

  it("excludes candidates below the trusted quality floor", () => {
    const candidates = Array.from({ length: 20 }, (_, index) =>
      makeCandidate(index, { qualityScore: index < 10 ? 0.1 : 0.9 }),
    );
    const result = allocateTsrgWindow(candidates, options({ windowSize: 20, minQuality: 0.5 }));

    expect(result.items).toHaveLength(10);
    expect(result.items.every(item => item.candidate.qualityScore >= 0.5)).toBe(true);
  });

  it("assigns overlapping candidates to only one reserved bucket", () => {
    const candidates = Array.from({ length: 20 }, (_, index) => makeCandidate(index));
    const result = allocateTsrgWindow(candidates, options({ windowSize: 20 }));

    const ids = result.items.map(item => item.candidate.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.buckets.discovery.selected).toBeGreaterThan(0);
    expect(result.buckets.fairness.selected).toBeGreaterThan(0);
  });

  it("is stable for the same seed and changes deterministic tie order for a new seed", () => {
    const candidates = Array.from({ length: 50 }, (_, index) =>
      makeCandidate(index, {
        topScore: 0.5,
        risingScore: null,
        fairnessQualified: false,
        fairnessScore: null,
        discoveryQualified: false,
        discoveryScore: null,
      }),
    );
    const first = allocateTsrgWindow(candidates, options({ windowSize: 20, seed: 11 }));
    const repeat = allocateTsrgWindow(candidates, options({ windowSize: 20, seed: 11 }));
    const changed = allocateTsrgWindow(candidates, options({ windowSize: 20, seed: 12 }));

    expect(first.items.map(item => item.candidate.id)).toEqual(repeat.items.map(item => item.candidate.id));
    expect(first.items.map(item => item.candidate.id)).not.toEqual(changed.items.map(item => item.candidate.id));
  });

  it("rejects duplicate IDs, invalid scores, and malformed caps", () => {
    expect(() => allocateTsrgWindow(
      [makeCandidate(1), makeCandidate(1)],
      options(),
    )).toThrow(/duplicate/i);

    expect(() => allocateTsrgWindow(
      [makeCandidate(1, { topScore: Number.NaN })],
      options(),
    )).toThrow(/invalid/i);

    expect(() => allocateTsrgWindow(
      [makeCandidate(1)],
      options({ maxPerAuthor: 0 }),
    )).toThrow(/options/i);
  });

  it("does not allocate candidates that fail server-established authorization", () => {
    const candidates = Array.from({ length: 20 }, (_, index) =>
      makeCandidate(index, { eligible: index % 2 === 0 }),
    );
    const result = allocateTsrgWindow(candidates, options({ windowSize: 20 }));

    expect(result.items).toHaveLength(10);
    expect(result.items.every(item => item.candidate.eligible)).toBe(true);
  });

  it("does not use opt-out discovery or unverified exposure as bucket inventory", () => {
    const candidates = Array.from({ length: 20 }, (_, index) =>
      makeCandidate(index, {
        discoveryQualified: false,
        discoveryScore: 0.99,
        fairnessQualified: false,
        fairnessScore: 0.99,
      }),
    );
    const result = allocateTsrgWindow(candidates, options({ windowSize: 20 }));

    expect(result.buckets.discovery.selected).toBe(0);
    expect(result.buckets.fairness.selected).toBe(0);
    expect(result.items).toHaveLength(20);
  });
});
