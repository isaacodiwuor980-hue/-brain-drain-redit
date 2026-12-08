/**
 * Cohort-sensitive comment signals for offline evaluation only.
 *
 * Cohorts are contextual to one parent post: they are derived from the
 * author's and voter's explicit post-level agree/disagree reactions.
 * Comment votes remain binary upvotes/downvotes. No comment text is read.
 *
 * This module is not wired to the API, database, or live TSRG. Its output is
 * a contribution-reception signal, never a truth, abuse, or factuality label.
 */

export type PostPosition = "agree" | "disagree";
export type PostReactionTier = "mouth" | "lunch" | "house" | "life";
export type CommentVoteDirection = "upvote" | "downvote";

export interface PostPositionSnapshot {
  readonly position: PostPosition;
  readonly tier: PostReactionTier;
}

export interface CommentVoteObservation {
  readonly voterId: string;
  readonly direction: CommentVoteDirection;
  /** Snapshot captured when the comment vote was cast; never inferred from text. */
  readonly voterPostPosition: PostPositionSnapshot | null;
}

export interface CommentAuthorSnapshot {
  readonly authorId: string;
  /** Snapshot captured when the comment was created. */
  readonly postPosition: PostPosition | null;
}

export interface CommentCohortPolicy {
  readonly priorMass: number;
  readonly sameSideDownvoteMultiplier: number;
  readonly crossSideUpvoteMultiplier: number;
  readonly crossSideDownvoteMultiplier: number;
  readonly sameSideShare: number;
  readonly crossSideShare: number;
}

export const DEFAULT_COMMENT_COHORT_POLICY: CommentCohortPolicy = Object.freeze({
  priorMass: 2,
  sameSideDownvoteMultiplier: 1.5,
  crossSideUpvoteMultiplier: 1.5,
  crossSideDownvoteMultiplier: 0.5,
  sameSideShare: 0.55,
  crossSideShare: 0.45,
});

const TIER_MASS: Readonly<Record<PostReactionTier, number>> = Object.freeze({
  mouth: 0,
  lunch: 1 / 3,
  house: 2 / 3,
  life: 1,
});

export interface CommentCohortSignals {
  /** Weighted masses, not public voter counts. */
  readonly sameSideUpvoteMass: number;
  readonly sameSideDownvoteMass: number;
  readonly crossSideUpvoteMass: number;
  readonly crossSideDownvoteMass: number;
  /** Signed normalized cohort signals. */
  readonly sameSideSignal: number;
  readonly crossSideSignal: number;
  /** Experimental adjustment in a bounded signed range; not a public score. */
  readonly rankingAdjustment: number;
  /** Evidence-volume indicator, not a calibrated probability. */
  readonly evidenceConfidence: number;
  readonly evidenceMass: number;
  readonly unclassifiedVotes: number;
  readonly zeroWeightVotes: number;
  readonly duplicateVoters: number;
  readonly selfVotes: number;
}

function assertUnitInterval(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${name} must be between zero and one`);
  }
}

function validatePolicy(policy: CommentCohortPolicy): void {
  if (!policy || !Number.isFinite(policy.priorMass) || policy.priorMass <= 0) {
    throw new RangeError("priorMass must be greater than zero");
  }
  for (const [name, value] of [
    ["sameSideDownvoteMultiplier", policy.sameSideDownvoteMultiplier],
    ["crossSideUpvoteMultiplier", policy.crossSideUpvoteMultiplier],
    ["crossSideDownvoteMultiplier", policy.crossSideDownvoteMultiplier],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0 || value > 4) {
      throw new RangeError(`${name} must be greater than zero and no greater than four`);
    }
  }
  assertUnitInterval(policy.sameSideShare, "sameSideShare");
  assertUnitInterval(policy.crossSideShare, "crossSideShare");
  if (Math.abs(policy.sameSideShare + policy.crossSideShare - 1) > 1e-9) {
    throw new RangeError("Cohort shares must sum to one");
  }
}

function validateObservation(vote: CommentVoteObservation): void {
  if (!vote || typeof vote.voterId !== "string" || !vote.voterId.trim() || vote.voterId.length > 128) {
    throw new RangeError("Invalid voter id");
  }
  if (vote.direction !== "upvote" && vote.direction !== "downvote") {
    throw new RangeError("Invalid comment vote direction");
  }
  if (vote.voterPostPosition !== null) {
    if (
      !vote.voterPostPosition ||
      (vote.voterPostPosition.position !== "agree" && vote.voterPostPosition.position !== "disagree") ||
      !Object.prototype.hasOwnProperty.call(TIER_MASS, vote.voterPostPosition.tier)
    ) {
      throw new RangeError("Invalid post-position snapshot");
    }
  }
}

function boundedSignal(numerator: number, mass: number, priorMass: number, maxMass: number): number {
  if (mass <= 0) return 0;
  return numerator / (maxMass * (mass + priorMass));
}

/**
 * Aggregates comment votes by how each voter positioned themselves on the
 * parent post relative to the comment author's position at comment creation.
 *
 * Snapshot semantics matter: later post-reaction changes must not silently
 * rewrite the cohort that existed when a comment or vote was made.
 *
 * The initial multipliers are experiment parameters only. They must be
 * calibrated against independently reviewed contribution-quality outcomes
 * before any production ranking use.
 */
export function scoreCommentCohorts(
  author: CommentAuthorSnapshot,
  observations: readonly CommentVoteObservation[],
  policy: CommentCohortPolicy = DEFAULT_COMMENT_COHORT_POLICY,
): CommentCohortSignals {
  if (!author || typeof author.authorId !== "string" || !author.authorId.trim() || author.authorId.length > 128) {
    throw new RangeError("Invalid comment author");
  }
  if (author.postPosition !== null && author.postPosition !== "agree" && author.postPosition !== "disagree") {
    throw new RangeError("Invalid author post-position snapshot");
  }
  if (!Array.isArray(observations)) throw new RangeError("Comment votes must be an array");
  validatePolicy(policy);
  observations.forEach(validateObservation);

  const byVoter = new Map<string, CommentVoteObservation[]>();
  for (const vote of observations) {
    const rows = byVoter.get(vote.voterId) ?? [];
    rows.push(vote);
    byVoter.set(vote.voterId, rows);
  }

  let sameSideUpvoteMass = 0;
  let sameSideDownvoteMass = 0;
  let crossSideUpvoteMass = 0;
  let crossSideDownvoteMass = 0;
  let unclassifiedVotes = 0;
  let zeroWeightVotes = 0;
  let duplicateVoters = 0;
  let selfVotes = 0;

  for (const [voterId, rows] of byVoter) {
    // Ambiguous duplicate active votes are excluded in full, not counted twice.
    if (rows.length !== 1) {
      duplicateVoters += 1;
      continue;
    }
    const vote = rows[0];
    if (voterId === author.authorId) {
      selfVotes += 1;
      continue;
    }
    if (!author.postPosition || !vote.voterPostPosition) {
      unclassifiedVotes += 1;
      continue;
    }
    const mass = TIER_MASS[vote.voterPostPosition.tier];
    if (mass === 0) {
      zeroWeightVotes += 1;
      continue;
    }

    const sameSide = vote.voterPostPosition.position === author.postPosition;
    if (sameSide && vote.direction === "upvote") sameSideUpvoteMass += mass;
    else if (sameSide) sameSideDownvoteMass += mass;
    else if (vote.direction === "upvote") crossSideUpvoteMass += mass;
    else crossSideDownvoteMass += mass;
  }

  const sameSideMass = sameSideUpvoteMass + sameSideDownvoteMass;
  const crossSideMass = crossSideUpvoteMass + crossSideDownvoteMass;
  const evidenceMass = sameSideMass + crossSideMass;
  const sameSideSignal = boundedSignal(
    sameSideUpvoteMass - policy.sameSideDownvoteMultiplier * sameSideDownvoteMass,
    sameSideMass,
    policy.priorMass,
    Math.max(1, policy.sameSideDownvoteMultiplier),
  );
  const crossSideSignal = boundedSignal(
    policy.crossSideUpvoteMultiplier * crossSideUpvoteMass -
      policy.crossSideDownvoteMultiplier * crossSideDownvoteMass,
    crossSideMass,
    policy.priorMass,
    Math.max(policy.crossSideUpvoteMultiplier, policy.crossSideDownvoteMultiplier),
  );
  const evidenceConfidence = evidenceMass / (evidenceMass + policy.priorMass);
  const rankingAdjustment = (
    policy.sameSideShare * sameSideSignal +
    policy.crossSideShare * crossSideSignal
  ) * evidenceConfidence;

  return Object.freeze({
    sameSideUpvoteMass,
    sameSideDownvoteMass,
    crossSideUpvoteMass,
    crossSideDownvoteMass,
    sameSideSignal,
    crossSideSignal,
    rankingAdjustment: Math.max(-1, Math.min(1, rankingAdjustment)),
    evidenceConfidence,
    evidenceMass,
    unclassifiedVotes,
    zeroWeightVotes,
    duplicateVoters,
    selfVotes,
  });
}
