import { describe, expect, it } from "vitest";
import { computeFairnessQualification } from "./exposure-fairness-v1";

const now = 1_760_000_000_000;

describe("exposure-fairness-v1", () => {
  it("deduplicates rapid page refreshes, ignores self-views and short flashes, and boosts under-exposed posts", () => {
    const result = computeFairnessQualification({
      postId: "p1",
      authorId: "author-1",
      nowMs: now,
      minUniqueImpressions: 2,
      targetUniqueImpressions: 10,
      impressions: [
        // Self-view ignored.
        { viewerId: "author-1", postId: "p1", authorId: "author-1", renderedAtMs: now - 5_000, dwellMs: 3_000 },
        // Ultra-short scroll-past flash (< 600ms) ignored.
        { viewerId: "v1", postId: "p1", authorId: "author-1", renderedAtMs: now - 5_000, dwellMs: 120 },
        // Genuine impression from v1, then refresh spam 60s later suppressed.
        { viewerId: "v1", postId: "p1", authorId: "author-1", renderedAtMs: now - 4_000, dwellMs: 1_500 },
        { viewerId: "v1", postId: "p1", authorId: "author-1", renderedAtMs: now - 1_000, dwellMs: 2_000 },
        // Second unique viewer v2.
        { viewerId: "v2", postId: "p1", authorId: "author-1", renderedAtMs: now - 2_000, dwellMs: 1_100 },
      ],
    });

    expect(result.uniqueGenuineImpressions).toBe(2);
    expect(result.suppressedRefreshCount).toBe(1);
    expect(result.fairnessQualified).toBe(true);
    expect(result.fairnessScore).toBe(1);
  });

  it("honors author or viewer tracking opt-out without inferring exposure", () => {
    const authorOptOut = computeFairnessQualification({
      postId: "p1",
      authorId: "author-1",
      authorOptedOut: true,
      nowMs: now,
      impressions: [
        { viewerId: "v1", postId: "p1", authorId: "author-1", renderedAtMs: now - 1_000, dwellMs: 2_000 },
      ],
    });
    expect(authorOptOut).toMatchObject({
      fairnessQualified: false,
      fairnessScore: null,
      uniqueGenuineImpressions: 0,
      suppressedOptOutCount: 1,
    });

    const viewerOptOut = computeFairnessQualification({
      postId: "p1",
      authorId: "author-1",
      nowMs: now,
      minUniqueImpressions: 2,
      targetUniqueImpressions: 10,
      impressions: [
        { viewerId: "v1", postId: "p1", authorId: "author-1", renderedAtMs: now - 1_000, dwellMs: 2_000, viewerOptedOut: true },
        { viewerId: "v2", postId: "p1", authorId: "author-1", renderedAtMs: now - 900, dwellMs: 2_000 },
        { viewerId: "v3", postId: "p1", authorId: "author-1", renderedAtMs: now - 800, dwellMs: 2_000 },
        { viewerId: "v4", postId: "p1", authorId: "author-1", renderedAtMs: now - 700, dwellMs: 2_000 },
      ],
    });
    expect(viewerOptOut.suppressedOptOutCount).toBe(1);
    expect(viewerOptOut.uniqueGenuineImpressions).toBe(3);
  });

  it("tapers fairness eligibility once target exposure is met", () => {
    const saturated = computeFairnessQualification({
      postId: "p1",
      authorId: "author-1",
      nowMs: now,
      minUniqueImpressions: 1,
      targetUniqueImpressions: 3,
      impressions: [
        { viewerId: "v1", postId: "p1", authorId: "author-1", renderedAtMs: now - 3_000, dwellMs: 1_000 },
        { viewerId: "v2", postId: "p1", authorId: "author-1", renderedAtMs: now - 2_000, dwellMs: 1_000 },
        { viewerId: "v3", postId: "p1", authorId: "author-1", renderedAtMs: now - 1_000, dwellMs: 1_000 },
      ],
    });
    expect(saturated).toMatchObject({ fairnessQualified: false, fairnessScore: null });
  });
});
