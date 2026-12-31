import { describe, expect, it } from "vitest";
import {
  scoreCommentCohortReception,
  scoreCommentCohorts,
  type CommentVoteObservation,
  type ParentPostTierSource,
  type PostReactionTier,
} from "./comment-cohort-v1";

const author = {
  commentAuthorId: "author-a",
  parentPostPosition: "agree" as const,
};

const vote = (
  voterId: string,
  direction: "upvote" | "downvote",
  position: "agree" | "disagree",
  parentPostTier: PostReactionTier | null = "life",
  parentPostTierSource: ParentPostTierSource = "explicit_choice",
): CommentVoteObservation => ({
  voterId,
  direction,
  voterParentPostSnapshot: {
    position,
    parentPostTier,
    parentPostTierSource,
  },
});

describe("offline cohort-sensitive comment reception", () => {
  it("keeps all four raw binary channels equal-weighted regardless of voter tier", () => {
    const result = scoreCommentCohorts(author, [
      vote("peer-up", "upvote", "agree", "mouth"),
      vote("peer-down", "downvote", "agree", "lunch"),
      vote("cross-up", "upvote", "disagree", "house"),
      vote("cross-down", "downvote", "disagree", "life"),
    ]);

    expect(result.rawSameSideUpvotes).toBe(1);
    expect(result.rawSameSideDownvotes).toBe(1);
    expect(result.rawCrossSideUpvotes).toBe(1);
    expect(result.rawCrossSideDownvotes).toBe(1);
    expect(result.rawClassifiedVotes).toBe(4);
  });

  it("retains Mouth participation in raw reception while assigning zero voter-commitment mass", () => {
    const result = scoreCommentCohorts(author, [
      vote("mouth-peer", "downvote", "agree", "mouth"),
    ]);

    expect(result.rawSameSideDownvotes).toBe(1);
    expect(result.rawClassifiedVotes).toBe(1);
    expect(result.explicitVoterParentPostTierVotes).toBe(1);
    expect(result.zeroCommitmentVoterParentPostTierVotes).toBe(1);
    expect(result.voterCommitmentWeightedSameSideDownvoteMass).toBe(0);
    expect(result.voterCommitmentMass).toBe(0);
  });

  it("uses only the voter's explicit parent-post tier in a separate sensitivity view", () => {
    const result = scoreCommentCohorts(author, [
      vote("lunch", "upvote", "agree", "lunch"),
      vote("house", "upvote", "agree", "house"),
      vote("life", "upvote", "agree", "life"),
    ]);

    expect(result.rawSameSideUpvotes).toBe(3);
    expect(result.voterCommitmentWeightedSameSideUpvoteMass).toBeCloseTo(2);
    expect(result.voterCommitmentMass).toBeCloseTo(2);
  });

  it("does not use a comment author's tier even if an accidental extra field is supplied", () => {
    const votes = [vote("reader", "downvote", "agree", "house")];
    const plain = scoreCommentCohorts(author, votes);
    const authorWithUnrelatedTier = {
      ...author,
      parentPostTier: "life",
      parentPostTierSource: "explicit_choice",
    };
    const withExtra = scoreCommentCohorts(authorWithUnrelatedTier, votes);

    expect(withExtra).toEqual(plain);
  });

  it("counts legacy defaults and unknown voter tier provenance in raw reception but never as explicit commitment", () => {
    const result = scoreCommentCohorts(author, [
      vote("legacy-life", "downvote", "agree", "life", "legacy_default"),
      vote("unknown-mouth", "upvote", "agree", "mouth", "unknown"),
    ]);

    expect(result.rawSameSideDownvotes).toBe(1);
    expect(result.rawSameSideUpvotes).toBe(1);
    expect(result.rawClassifiedVotes).toBe(2);
    expect(result.nonExplicitVoterParentPostTierVotes).toBe(2);
    expect(result.explicitVoterParentPostTierVotes).toBe(0);
    expect(result.voterCommitmentMass).toBe(0);
  });

  it("does not guess cohorts when the author or voter position is missing", () => {
    const noAuthorPosition = scoreCommentCohorts(
      { commentAuthorId: "author-a", parentPostPosition: null },
      [vote("peer", "upvote", "agree")],
    );
    const noVoterPosition = scoreCommentCohorts(author, [{
      voterId: "unknown-position",
      direction: "upvote",
      voterParentPostSnapshot: null,
    }]);

    expect(noAuthorPosition.unclassifiedVotes).toBe(1);
    expect(noVoterPosition.unclassifiedVotes).toBe(1);
    expect(noAuthorPosition.rawClassifiedVotes).toBe(0);
    expect(noVoterPosition.rawClassifiedVotes).toBe(0);
  });

  it("excludes self-votes and ambiguous duplicate active voter rows", () => {
    const result = scoreCommentCohorts(author, [
      vote("author-a", "upvote", "agree"),
      vote("duplicate", "upvote", "agree"),
      vote("duplicate", "downvote", "agree"),
      vote("valid", "upvote", "disagree"),
    ]);

    expect(result.selfVotes).toBe(1);
    expect(result.duplicateVoters).toBe(1);
    expect(result.rawClassifiedVotes).toBe(1);
    expect(result.rawCrossSideUpvotes).toBe(1);
  });

  it("does not mutate supplied snapshots or observations", () => {
    const votes = [vote("peer", "upvote", "agree", "lunch")];
    const before = structuredClone(votes);
    scoreCommentCohorts(author, votes);
    expect(votes).toEqual(before);
  });

  it("rejects padded or non-canonical voter and author identifiers", () => {
    expect(() => scoreCommentCohorts(
      { commentAuthorId: "author-a ", parentPostPosition: "agree" },
      [vote("peer", "upvote", "agree")],
    )).toThrow("Invalid comment author id");

    expect(() => scoreCommentCohorts(author, [
      vote(" peer", "upvote", "agree"),
    ])).toThrow("Invalid voter id");

    expect(() => scoreCommentCohorts(author, [
      vote("peer ", "upvote", "agree"),
    ])).toThrow("Invalid voter id");
  });

  it("rejects malformed positions, directions, tiers, and provenance", () => {
    expect(() => scoreCommentCohorts(author, [{
      voterId: "x",
      direction: "neutral" as never,
      voterParentPostSnapshot: {
        position: "agree",
        parentPostTier: "life",
        parentPostTierSource: "explicit_choice",
      },
    }])).toThrow(RangeError);

    expect(() => scoreCommentCohorts(author, [{
      voterId: "x",
      direction: "upvote",
      voterParentPostSnapshot: {
        position: "neutral",
        parentPostTier: "life",
        parentPostTierSource: "explicit_choice",
      },
    } as never])).toThrow(RangeError);

    expect(() => scoreCommentCohorts(author, [{
      voterId: "x",
      direction: "upvote",
      voterParentPostSnapshot: {
        position: "agree",
        parentPostTier: "life",
        parentPostTierSource: "inferred",
      },
    } as never])).toThrow(RangeError);

    expect(() => scoreCommentCohorts(author, [{
      voterId: "x",
      direction: "upvote",
      voterParentPostSnapshot: {
        position: "agree",
        parentPostTier: null,
        parentPostTierSource: "explicit_choice",
      },
    }])).toThrow(RangeError);
  });
  it("penalizes same-side downvotes more than cross-side disagreement when the supplied policy says so", () => {
    const sameSide = scoreCommentCohorts(author, [
      vote("peer", "downvote", "agree"),
      vote("supporter", "upvote", "agree"),
    ]);
    const crossSide = scoreCommentCohorts(author, [
      vote("peer", "downvote", "disagree"),
      vote("supporter", "upvote", "agree"),
    ]);
    const weights = {
      sameSideUpvote: 1,
      sameSideDownvote: 1,
      crossSideUpvote: 1,
      crossSideDownvote: 0.25,
    };
    const sameSideScore = scoreCommentCohortReception(sameSide, weights);
    const crossSideScore = scoreCommentCohortReception(crossSide, weights);

    expect(sameSideScore.oppositionMass).toBeGreaterThan(crossSideScore.oppositionMass);
    expect(sameSideScore.score).toBeLessThan(crossSideScore.score!);
    expect(sameSide.rawSameSideDownvotes).toBe(1);
    expect(crossSide.rawCrossSideDownvotes).toBe(1);
  });

  it("returns unknown when no classified comment-vote evidence exists", () => {
    const result = scoreCommentCohorts(author, []);
    expect(scoreCommentCohortReception(result, {
      sameSideUpvote: 1,
      sameSideDownvote: 1,
      crossSideUpvote: 1,
      crossSideDownvote: 0.25,
    })).toEqual({
      score: null,
      rankingScore: 0,
      supportMass: 0,
      oppositionMass: 0,
      evidenceMass: 0,
    });
  });

  it("requires an explicit policy with stronger same-side downvote weight", () => {
    const result = scoreCommentCohorts(author, [vote("peer", "downvote", "agree")]);
    expect(() => scoreCommentCohortReception(result, {
      sameSideUpvote: 1,
      sameSideDownvote: 0.25,
      crossSideUpvote: 1,
      crossSideDownvote: 0.25,
    })).toThrow(RangeError);
  });

});

it("ranks a long record above a single upvote", () => {
  const weights = { sameSideUpvote: 1, sameSideDownvote: 1, crossSideUpvote: 1, crossSideDownvote: 0.25 };
  const base = scoreCommentCohorts({ commentAuthorId: "a", parentPostPosition: "agree" }, []);
  const rank = (up: number, down: number) =>
    scoreCommentCohortReception({ ...base, rawSameSideUpvotes: up, rawSameSideDownvotes: down }, weights).rankingScore;
  expect(rank(99, 1)).toBeGreaterThan(rank(1, 0));
});
