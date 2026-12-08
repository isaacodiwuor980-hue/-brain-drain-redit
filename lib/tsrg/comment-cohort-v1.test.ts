import { describe, expect, it } from "vitest";
import {
  DEFAULT_COMMENT_COHORT_POLICY,
  scoreCommentCohorts,
  type CommentVoteObservation,
} from "./comment-cohort-v1";

const author = { authorId: "author-a", postPosition: "agree" as const };
const observation = (
  voterId: string,
  direction: "upvote" | "downvote",
  position: "agree" | "disagree",
  tier: "mouth" | "lunch" | "house" | "life" = "life",
): CommentVoteObservation => ({
  voterId,
  direction,
  voterPostPosition: { position, tier },
});

describe("offline cohort-sensitive comment signals", () => {
  it("keeps comment reactions binary and classifies same-side and cross-side votes", () => {
    const result = scoreCommentCohorts(author, [
      observation("peer-up", "upvote", "agree"),
      observation("peer-down", "downvote", "agree"),
      observation("cross-up", "upvote", "disagree"),
      observation("cross-down", "downvote", "disagree"),
    ]);
    expect(result.sameSideUpvoteMass).toBe(1);
    expect(result.sameSideDownvoteMass).toBe(1);
    expect(result.crossSideUpvoteMass).toBe(1);
    expect(result.crossSideDownvoteMass).toBe(1);
    expect(result.evidenceMass).toBe(4);
  });

  it("gives a same-side downvote a stronger negative effect than a cross-side downvote", () => {
    const peer = scoreCommentCohorts(author, [observation("peer", "downvote", "agree")]);
    const cross = scoreCommentCohorts(author, [observation("cross", "downvote", "disagree")]);
    expect(peer.rankingAdjustment).toBeLessThan(0);
    expect(cross.rankingAdjustment).toBeLessThan(0);
    expect(Math.abs(peer.rankingAdjustment)).toBeGreaterThan(Math.abs(cross.rankingAdjustment));
  });

  it("recognizes an opposing-side upvote as positive cross-perspective acceptance", () => {
    const result = scoreCommentCohorts(author, [
      observation("opposition", "upvote", "disagree"),
    ]);
    expect(result.crossSideUpvoteMass).toBe(1);
    expect(result.crossSideSignal).toBeGreaterThan(0);
    expect(result.rankingAdjustment).toBeGreaterThan(0);
  });

  it("does not equate agreement with the post to agreement with every comment by that side", () => {
    // The peer can reject a comment even while holding the same post position.
    const result = scoreCommentCohorts(author, [
      observation("peer", "downvote", "agree"),
      observation("opponent", "upvote", "disagree"),
    ]);
    expect(result.sameSideDownvoteMass).toBe(1);
    expect(result.crossSideUpvoteMass).toBe(1);
    expect(result.rankingAdjustment).toBeGreaterThan(-1);
    expect(result.rankingAdjustment).toBeLessThan(1);
  });

  it("uses the selected post reaction tier as evidence mass; Mouth remains zero-weight", () => {
    const result = scoreCommentCohorts(author, [
      observation("mouth", "downvote", "agree", "mouth"),
      observation("lunch", "upvote", "agree", "lunch"),
      observation("house", "upvote", "agree", "house"),
      observation("life", "upvote", "agree", "life"),
    ]);
    expect(result.zeroWeightVotes).toBe(1);
    expect(result.sameSideUpvoteMass).toBeCloseTo(1 / 3 + 2 / 3 + 1);
    expect(result.sameSideDownvoteMass).toBe(0);
  });

  it("does not guess cohorts when a voter or author has no post-position snapshot", () => {
    const noAuthorPosition = scoreCommentCohorts(
      { authorId: "author-a", postPosition: null },
      [observation("peer", "upvote", "agree")],
    );
    const noVoterPosition = scoreCommentCohorts(author, [{
      voterId: "unknown",
      direction: "upvote",
      voterPostPosition: null,
    }]);
    expect(noAuthorPosition.unclassifiedVotes).toBe(1);
    expect(noVoterPosition.unclassifiedVotes).toBe(1);
    expect(noAuthorPosition.evidenceMass).toBe(0);
    expect(noVoterPosition.evidenceMass).toBe(0);
  });

  it("excludes self-votes and duplicate active voter rows", () => {
    const result = scoreCommentCohorts(author, [
      observation("author-a", "upvote", "agree"),
      observation("duplicate", "upvote", "agree"),
      observation("duplicate", "downvote", "agree"),
      observation("valid", "upvote", "disagree"),
    ]);
    expect(result.selfVotes).toBe(1);
    expect(result.duplicateVoters).toBe(1);
    expect(result.crossSideUpvoteMass).toBe(1);
    expect(result.sameSideUpvoteMass).toBe(0);
  });

  it("shrinks evidence confidence when observations are sparse", () => {
    const one = scoreCommentCohorts(author, [observation("one", "upvote", "agree")]);
    const many = scoreCommentCohorts(author, Array.from(
      { length: 20 },
      (_, index) => observation(`peer-${index}`, "upvote", "agree"),
    ));
    expect(many.evidenceConfidence).toBeGreaterThan(one.evidenceConfidence);
  });

  it("rejects malformed observations and invalid policies", () => {
    expect(() => scoreCommentCohorts(author, [{
      voterId: "x", direction: "neutral" as never,
      voterPostPosition: { position: "agree", tier: "life" },
    }])).toThrow(RangeError);
    expect(() => scoreCommentCohorts(author, [{
      voterId: "x", direction: "upvote",
      voterPostPosition: { position: "neutral", tier: "life" } as never,
    }])).toThrow(RangeError);
    expect(() => scoreCommentCohorts(author, [], {
      ...DEFAULT_COMMENT_COHORT_POLICY,
      sameSideShare: 0.9,
    })).toThrow(RangeError);
  });
});
