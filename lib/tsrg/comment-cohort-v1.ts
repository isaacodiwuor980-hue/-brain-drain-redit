/**
 * Offline-only comment reception aggregation.
 *
 * The baseline is four equal-weight binary comment-vote counts. It preserves
 * Mouth participation and never interprets reception as truth, expertise,
 * abuse, or factuality.
 *
 * A separate voter-commitment sensitivity view uses only an explicitly
 * selected tier on the VOTER'S OWN parent-post reaction. It is not part of the
 * comment vote and cannot alter comment vote totals, ranking, visibility,
 * moderation, or author reputation.
 *
 * The input must already be authorized and server-derived. This module is
 * not connected to live ranking, API routes, database writes, or event capture.
 */

export type PostPosition = "agree" | "disagree";
export type PostReactionTier = "mouth" | "lunch" | "house" | "life";
export type ParentPostTierSource = "explicit_choice" | "legacy_default" | "unknown";
export type CommentVoteDirection = "upvote" | "downvote";

export interface VoterParentPostSnapshot {
  /** Voter's explicit position on the comment's parent post at vote time. */
  readonly position: PostPosition;
  /** Voter's own parent-post reaction tier, not a tier on the comment vote. */
  readonly parentPostTier: PostReactionTier | null;
  readonly parentPostTierSource: ParentPostTierSource;
}

export interface CommentVoteObservation {
  readonly voterId: string;
  readonly direction: CommentVoteDirection;
  /** Immutable parent-post snapshot captured when the binary comment vote was cast. */
  readonly voterParentPostSnapshot: VoterParentPostSnapshot | null;
}

export interface CommentAuthorSnapshot {
  readonly commentAuthorId: string;
  /** Author's explicit position on the parent post, captured at comment creation. */
  readonly parentPostPosition: PostPosition | null;
}

export interface CommentCohortSignals {
  /** Equal-weight raw counts. Tier provenance never changes these four counts. */
  readonly rawSameSideUpvotes: number;
  readonly rawSameSideDownvotes: number;
  readonly rawCrossSideUpvotes: number;
  readonly rawCrossSideDownvotes: number;
  readonly rawClassifiedVotes: number;

  /**
   * Separate offline sensitivity analysis, weighted by each voter's own
   * explicit tier on the parent post. These are not comment-vote weights.
   */
  readonly voterCommitmentWeightedSameSideUpvoteMass: number;
  readonly voterCommitmentWeightedSameSideDownvoteMass: number;
  readonly voterCommitmentWeightedCrossSideUpvoteMass: number;
  readonly voterCommitmentWeightedCrossSideDownvoteMass: number;
  readonly explicitVoterParentPostTierVotes: number;
  readonly nonExplicitVoterParentPostTierVotes: number;
  readonly zeroCommitmentVoterParentPostTierVotes: number;
  readonly voterCommitmentMass: number;

  /** Data-quality and exclusion counters. */
  readonly unclassifiedVotes: number;
  readonly duplicateVoters: number;
  readonly selfVotes: number;
}

const TIER_COMMITMENT_MASS: Readonly<Record<PostReactionTier, number>> = Object.freeze({
  mouth: 0,
  lunch: 1 / 3,
  house: 2 / 3,
  life: 1,
});

const TIER_SOURCES = new Set<string>([
  "explicit_choice",
  "legacy_default",
  "unknown",
]);

function validateId(value: unknown, label: string, maxLength: number): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > maxLength ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) {
    throw new RangeError(`Invalid ${label}`);
  }
}

function validatePosition(value: unknown, label: string): asserts value is PostPosition {
  if (value !== "agree" && value !== "disagree") {
    throw new RangeError(`Invalid ${label}`);
  }
}

function validateVoterSnapshot(snapshot: VoterParentPostSnapshot): void {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new RangeError("Invalid voter parent-post snapshot");
  }
  validatePosition(snapshot.position, "voter parent-post position");
  if (!TIER_SOURCES.has(snapshot.parentPostTierSource)) {
    throw new RangeError("Invalid voter parent-post tier provenance");
  }
  if (
    snapshot.parentPostTier !== null &&
    !Object.prototype.hasOwnProperty.call(TIER_COMMITMENT_MASS, snapshot.parentPostTier)
  ) {
    throw new RangeError("Invalid voter parent-post tier");
  }
  if (snapshot.parentPostTierSource === "explicit_choice" && snapshot.parentPostTier === null) {
    throw new RangeError("An explicit voter parent-post tier choice must include its tier");
  }
}

function validateObservation(vote: CommentVoteObservation): void {
  if (!vote || typeof vote !== "object" || Array.isArray(vote)) {
    throw new RangeError("Invalid comment vote observation");
  }
  validateId(vote.voterId, "voter id", 128);
  if (vote.direction !== "upvote" && vote.direction !== "downvote") {
    throw new RangeError("Invalid comment vote direction");
  }
  if (vote.voterParentPostSnapshot !== null) {
    validateVoterSnapshot(vote.voterParentPostSnapshot);
  }
}

/**
 * Counts binary comment reception using the comment author's immutable
 * parent-post position versus each voter's immutable vote-time position.
 *
 * The raw four-channel matrix is unit-weighted. The optional commitment
 * sensitivity view uses only the voter's own explicit parent-post tier.
 * The author's tier is neither accepted nor read by this contract.
 *
 * Duplicate active rows and self-votes are excluded; missing positions remain
 * unclassified. No tier is attached to, or changes the weight of, a comment vote.
 */
export function scoreCommentCohorts(
  author: CommentAuthorSnapshot,
  observations: readonly CommentVoteObservation[],
): CommentCohortSignals {
  if (!author || typeof author !== "object" || Array.isArray(author)) {
    throw new RangeError("Invalid comment author snapshot");
  }
  validateId(author.commentAuthorId, "comment author id", 128);
  if (author.parentPostPosition !== null) {
    validatePosition(author.parentPostPosition, "author parent-post position");
  }
  if (!Array.isArray(observations)) throw new RangeError("Comment votes must be an array");
  observations.forEach(validateObservation);

  const byVoter = new Map<string, CommentVoteObservation[]>();
  for (const vote of observations) {
    const rows = byVoter.get(vote.voterId) ?? [];
    rows.push(vote);
    byVoter.set(vote.voterId, rows);
  }

  let rawSameSideUpvotes = 0;
  let rawSameSideDownvotes = 0;
  let rawCrossSideUpvotes = 0;
  let rawCrossSideDownvotes = 0;

  let voterCommitmentWeightedSameSideUpvoteMass = 0;
  let voterCommitmentWeightedSameSideDownvoteMass = 0;
  let voterCommitmentWeightedCrossSideUpvoteMass = 0;
  let voterCommitmentWeightedCrossSideDownvoteMass = 0;
  let explicitVoterParentPostTierVotes = 0;
  let nonExplicitVoterParentPostTierVotes = 0;
  let zeroCommitmentVoterParentPostTierVotes = 0;

  let unclassifiedVotes = 0;
  let duplicateVoters = 0;
  let selfVotes = 0;

  for (const [voterId, rows] of byVoter) {
    // If an allegedly active voter has multiple rows, exclude all ambiguous rows.
    if (rows.length !== 1) {
      duplicateVoters += 1;
      continue;
    }

    const vote = rows[0];
    if (voterId === author.commentAuthorId) {
      selfVotes += 1;
      continue;
    }

    const voterSnapshot = vote.voterParentPostSnapshot;
    if (author.parentPostPosition === null || voterSnapshot === null) {
      unclassifiedVotes += 1;
      continue;
    }

    const sameSide = voterSnapshot.position === author.parentPostPosition;
    if (sameSide && vote.direction === "upvote") rawSameSideUpvotes += 1;
    else if (sameSide) rawSameSideDownvotes += 1;
    else if (vote.direction === "upvote") rawCrossSideUpvotes += 1;
    else rawCrossSideDownvotes += 1;

    // The voter's parent-post tier affects only the separate sensitivity view.
    // It never changes the raw binary comment-vote count.
    if (voterSnapshot.parentPostTierSource !== "explicit_choice") {
      nonExplicitVoterParentPostTierVotes += 1;
      continue;
    }

    explicitVoterParentPostTierVotes += 1;
    const tier = voterSnapshot.parentPostTier;
    if (tier === null) {
      // validateVoterSnapshot already prevents this; retain a defensive guard.
      nonExplicitVoterParentPostTierVotes += 1;
      explicitVoterParentPostTierVotes -= 1;
      continue;
    }

    const mass = TIER_COMMITMENT_MASS[tier];
    if (mass === 0) {
      // An explicitly selected Mouth tier remains in the raw channel but has
      // zero mass in this separate voter-commitment sensitivity calculation.
      zeroCommitmentVoterParentPostTierVotes += 1;
      continue;
    }

    if (sameSide && vote.direction === "upvote") voterCommitmentWeightedSameSideUpvoteMass += mass;
    else if (sameSide) voterCommitmentWeightedSameSideDownvoteMass += mass;
    else if (vote.direction === "upvote") voterCommitmentWeightedCrossSideUpvoteMass += mass;
    else voterCommitmentWeightedCrossSideDownvoteMass += mass;
  }

  const rawClassifiedVotes =
    rawSameSideUpvotes + rawSameSideDownvotes + rawCrossSideUpvotes + rawCrossSideDownvotes;
  const voterCommitmentMass =
    voterCommitmentWeightedSameSideUpvoteMass +
    voterCommitmentWeightedSameSideDownvoteMass +
    voterCommitmentWeightedCrossSideUpvoteMass +
    voterCommitmentWeightedCrossSideDownvoteMass;

  return Object.freeze({
    rawSameSideUpvotes,
    rawSameSideDownvotes,
    rawCrossSideUpvotes,
    rawCrossSideDownvotes,
    rawClassifiedVotes,
    voterCommitmentWeightedSameSideUpvoteMass,
    voterCommitmentWeightedSameSideDownvoteMass,
    voterCommitmentWeightedCrossSideUpvoteMass,
    voterCommitmentWeightedCrossSideDownvoteMass,
    explicitVoterParentPostTierVotes,
    nonExplicitVoterParentPostTierVotes,
    zeroCommitmentVoterParentPostTierVotes,
    voterCommitmentMass,
    unclassifiedVotes,
    duplicateVoters,
    selfVotes,
  });
}

export interface CommentCohortReceptionWeights {
  readonly sameSideUpvote: number;
  readonly sameSideDownvote: number;
  readonly crossSideUpvote: number;
  readonly crossSideDownvote: number;
}

/** Imagined neutral evidence added before ranking. */
export const RECEPTION_PRIOR_MASS = 4;

export interface CommentCohortReceptionScore {
  /** Bounded [-1, 1] reception heuristic; not truth, expertise or abuse. */
  readonly score: number | null;
  /** Sort by this: the same ratio pulled toward 0 until there is enough evidence. */
  readonly rankingScore: number;
  readonly supportMass: number;
  readonly oppositionMass: number;
  readonly evidenceMass: number;
}

/**
 * Derive an optional reception heuristic from the raw cohort matrix.
 *
 * The policy must explicitly weight same-side downvotes more than cross-side
 * downvotes. This encodes the product distinction between an author's own
 * discussion cohort identifying a weak contribution and disagreement from an
 * opposing cohort. No default coefficients are invented here; callers must
 * supply calibrated weights. This remains offline-only until exposure,
 * authorization, subgroup and manipulation validation are complete.
 */
export function scoreCommentCohortReception(
  cohorts: CommentCohortSignals,
  weights: CommentCohortReceptionWeights,
): CommentCohortReceptionScore {
  if (!cohorts || typeof cohorts !== "object" || Array.isArray(cohorts)) {
    throw new RangeError("Invalid comment cohort signals");
  }
  const requiredWeights: readonly (keyof CommentCohortReceptionWeights)[] = [
    "sameSideUpvote",
    "sameSideDownvote",
    "crossSideUpvote",
    "crossSideDownvote",
  ];
  if (
    !weights ||
    typeof weights !== "object" ||
    Array.isArray(weights) ||
    Object.keys(weights).length !== requiredWeights.length ||
    requiredWeights.some(key => !Object.prototype.hasOwnProperty.call(weights, key))
  ) {
    throw new RangeError("Invalid comment cohort weight policy");
  }
  for (const name of requiredWeights) {
    const value = weights[name];
    if (!Number.isFinite(value) || value < 0 || value > 10) {
      throw new RangeError(`Invalid comment cohort weight: ${name}`);
    }
  }
  if (weights.sameSideDownvote <= weights.crossSideDownvote) {
    throw new RangeError("Same-side downvotes must weigh more than cross-side downvotes");
  }

  const counts = [
    cohorts.rawSameSideUpvotes,
    cohorts.rawSameSideDownvotes,
    cohorts.rawCrossSideUpvotes,
    cohorts.rawCrossSideDownvotes,
  ];
  if (counts.some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new RangeError("Invalid comment cohort counts");
  }

  const supportMass =
    cohorts.rawSameSideUpvotes * weights.sameSideUpvote +
    cohorts.rawCrossSideUpvotes * weights.crossSideUpvote;
  const oppositionMass =
    cohorts.rawSameSideDownvotes * weights.sameSideDownvote +
    cohorts.rawCrossSideDownvotes * weights.crossSideDownvote;
  const evidenceMass = supportMass + oppositionMass;
  return Object.freeze({
    score: evidenceMass === 0 ? null : (supportMass - oppositionMass) / evidenceMass,
    // One upvote must not outrank 99 out of 100.
    rankingScore: (supportMass - oppositionMass) / (evidenceMass + RECEPTION_PRIOR_MASS),
    supportMass,
    oppositionMass,
    evidenceMass,
  });
}
