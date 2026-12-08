import { describe, expect, it } from "vitest";
import {
  scoreCommentCohorts,
  type CommentVoteObservation,
  type PostReactionTier,
  type PostReactionTierSource,
} from "./comment-cohort-v1";

const author = { authorId: "author-a", postPosition: "agree" as const };

const observation = (
  voterId: string,
  direction: "upvote" | "downvote",
  position: "agree" | "disagree",
  tier: PostReactionTier | null = "life",
  tierSource: PostReactionTierSource = "explicit_choice",
): CommentVoteObservation => ({
  voterId,
  direction,
  voterPostPosition: { position, tier, tierSource },
});

describe("offline cohort-sensitive comment reception", () => {
  it("keeps the four raw binary channels equal-weighted and separate", () => {
    const result = scoreCommentCohorts(author, [
      observation("peer-up", "upvote", "agree"),
      observation("peer-down", "downvote", "agree"),
      observation("cross-up", "upvote", "disagree"),
      observation("cross-down", "downvote", "disagree"),
    ]);

    expect(result.rawSameSideUpvotes).toBe(1);
    expect(result.rawSameSideDownvotes).toBe(1);
    expect(result.rawCrossSideUpvotes).toBe(1);
    expect(result.rawCrossSideDownvotes).toBe(1);
    expect(result.rawClassifiedVotes).toBe(4);
  });

  it("retains Mouth participation in raw reception while assigning zero commitment mass", () => {
    const result = scoreCommentCohorts(author, [
      observation("mouth-peer", "downvote", "agree", "mouth"),
    ]);

    expect(result.rawSameSideDownvotes).toBe(1);
    expect(result.rawClassifiedVotes).toBe(1);
    expect(result.explicitTierVotes).toBe(1);
    expect(result.zeroCommitmentTierVotes).toBe(1);
    expect(result.commitmentWeightedSameSideDownvoteMass).toBe(0);
    expect(result.commitmentMass).toBe(0);
  });

  it("uses explicit tier choices only in the separate commitment sensitivity view", () => {
    const result = scoreCommentCohorts(author, [
      observation("lunch", "upvote", "agree", "lunch"),
      observation("house", "upvote", "agree", "house"),
      observation("life", "upvote", "agree", "life"),
    ]);

    expect(result.rawSameSideUpvotes).toBe(3);
    expect(result.commitmentWeightedSameSideUpvoteMass).toBeCloseTo(2);
    expect(result.commitmentMass).toBeCloseTo(2);
  });

  it("counts legacy defaults and unknown tier provenance in raw reception but never as explicit commitment", () => {
    const result = scoreCommentCohorts(author, [
      observation("legacy-life", "downvote", "agree", "life", "legacy_default"),
      observation("unknown-mouth", "upvote", "agree", "mouth", "unknown"),
    ]);

    expect(result.rawSameSideDownvotes).toBe(1);
    expect(result.rawSameSideUpvotes).toBe(1);
    expect(result.rawClassifiedVotes).toBe(2);
    expect(result.nonExplicitTierProvenanceVotes).toBe(2);
    expect(result.explicitTierVotes).toBe(0);
    expect(result.commitmentMass).toBe(0);
  });

  it("does not guess cohorts when the author or voter position is missing", () => {
    const noAuthorPosition = scoreCommentCohorts(
      { authorId: "author-a", postPosition: null },
      [observation("peer", "upvote", "agree")],
    );
    const noVoterPosition = scoreCommentCohorts(author, [{
      voterId: "unknown-position",
      direction: "upvote",
      voterPostPosition: null,
    }]);

    expect(noAuthorPosition.unclassifiedVotes).toBe(1);
    expect(noVoterPosition.unclassifiedVotes).toBe(1);
    expect(noAuthorPosition.rawClassifiedVotes).toBe(0);
    expect(noVoterPosition.rawClassifiedVotes).toBe(0);
  });

  it("excludes self-votes and ambiguous duplicate active voter rows", () => {
    const result = scoreCommentCohorts(author, [
      observation("author-a", "upvote", "agree"),
      observation("duplicate", "upvote", "agree"),
      observation("duplicate", "downvote", "agree"),
      observation("valid", "upvote", "disagree"),
    ]);

    expect(result.selfVotes).toBe(1);
    expect(result.duplicateVoters).toBe(1);
    expect(result.rawClassifiedVotes).toBe(1);
    expect(result.rawCrossSideUpvotes).toBe(1);
  });

  it("does not mutate supplied snapshots or observations", () => {
    const votes = [observation("peer", "upvote", "agree", "lunch")];
    const before = structuredClone(votes);
    scoreCommentCohorts(author, votes);
    expect(votes).toEqual(before);
  });

  it("rejects malformed positions, directions, tiers, and provenance", () => {
    expect(() => scoreCommentCohorts(author, [{
      voterId: "x",
      direction: "neutral" as never,
      voterPostPosition: { position: "agree", tier: "life", tierSource: "explicit_choice" },
    }])).toThrow(RangeError);

    expect(() => scoreCommentCohorts(author, [{
      voterId: "x",
      direction: "upvote",
      voterPostPosition: { position: "neutral", tier: "life", tierSource: "explicit_choice" } as never,
    }])).toThrow(RangeError);

    expect(() => scoreCommentCohorts(author, [{
      voterId: "x",
      direction: "upvote",
      voterPostPosition: { position: "agree", tier: "life", tierSource: "inferred" } as never,
    }])).toThrow(RangeError);

    expect(() => scoreCommentCohorts(author, [{
      voterId: "x",
      direction: "upvote",
      voterPostPosition: { position: "agree", tier: null, tierSource: "explicit_choice" },
    }])).toThrow(RangeError);
  });
});
