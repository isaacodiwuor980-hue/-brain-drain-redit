/**
 * Offline-only comment reception aggregation.
 *
 * The baseline is four equal-weight binary comment-vote counts. It preserves
 * Mouth participation and never interprets reception as truth, expertise,
 * abuse, or factuality.
 *
 * A separate commitment-weighted sensitivity view is emitted only for
 * explicit parent-post tier choices. Legacy defaults are never treated as
 * explicit commitments. Neither view is connected to live ranking or APIs.
 */

export type PostPosition = "agree" | "disagree";
export type PostReactionTier = "mouth" | "lunch" | "house" | "life";
export type PostReactionTierSource = "explicit_choice" | "legacy_default" | "unknown";
export type CommentVoteDirection = "upvote" | "downvote";

export interface PostPositionSnapshot {
  readonly position: PostPosition;
  readonly tier: PostReactionTier | null;
  readonly tierSource: PostReactionTierSource;
}

export interface CommentVoteObservation {
  readonly voterId: string;
  readonly direction: CommentVoteDirection;
  /** Snapshot captured when the binary comment vote was cast. */
  readonly voterPostPosition: PostPositionSnapshot | null;
}

export interface CommentAuthorSnapshot {
  readonly authorId: string;
  /** Explicit parent-post position captured when the comment was created. */
  readonly postPosition: PostPosition | null;
}

export interface CommentCohortSignals {
  /** Equal-weight raw counts. Mouth and legacy-tier voters remain represented. */
  readonly rawSameSideUpvotes: number;
  readonly rawSameSideDownvotes: number;
  readonly rawCrossSideUpvotes: number;
  readonly rawCrossSideDownvotes: number;
  readonly rawClassifiedVotes: number;

  /**
   * Separate sensitivity-analysis masses. These are not comment-vote weights
   * and must not affect ranking, display, moderation, or author reputation.
   * Only explicit parent-post tier choices contribute.
   */
  readonly commitmentWeightedSameSideUpvoteMass: number;
  readonly commitmentWeightedSameSideDownvoteMass: number;
  readonly commitmentWeightedCrossSideUpvoteMass: number;
  readonly commitmentWeightedCrossSideDownvoteMass: number;
  readonly explicitTierVotes: number;
  readonly nonExplicitTierProvenanceVotes: number;
  readonly zeroCommitmentTierVotes: number;
  readonly commitmentMass: number;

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
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new RangeError(`Invalid ${label}`);
  }
}

function validatePosition(value: unknown, label: string): asserts value is PostPosition {
  if (value !== "agree" && value !== "disagree") {
    throw new RangeError(`Invalid ${label}`);
  }
}

function validateSnapshot(snapshot: PostPositionSnapshot): void {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new RangeError("Invalid post-position snapshot");
  }
  validatePosition(snapshot.position, "post position");
  if (!TIER_SOURCES.has(snapshot.tierSource)) {
    throw new RangeError("Invalid post reaction tier provenance");
  }
  if (snapshot.tier !== null && !Object.prototype.hasOwnProperty.call(TIER_COMMITMENT_MASS, snapshot.tier)) {
    throw new RangeError("Invalid post reaction tier");
  }
  if (snapshot.tierSource === "explicit_choice" && snapshot.tier === null) {
    throw new RangeError("An explicit tier choice must include its tier");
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
  if (vote.voterPostPosition !== null) validateSnapshot(vote.voterPostPosition);
}

/**
 * Counts binary comment reception by the comment author's immutable
 * parent-post position versus each voter's immutable vote-time position.
 *
 * The raw four-channel matrix is unit-weighted. Commitment masses are a
 * separate sensitivity view and require provenance === "explicit_choice".
 * Duplicate active rows and self-votes are excluded; missing positions remain
 * unclassified. The input must already be authorized and server-derived.
 */
export function scoreCommentCohorts(
  author: CommentAuthorSnapshot,
  observations: readonly CommentVoteObservation[],
): CommentCohortSignals {
  if (!author || typeof author !== "object" || Array.isArray(author)) {
    throw new RangeError("Invalid comment author snapshot");
  }
  validateId(author.authorId, "comment author id", 128);
  if (author.postPosition !== null) validatePosition(author.postPosition, "author post-position snapshot");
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

  let commitmentWeightedSameSideUpvoteMass = 0;
  let commitmentWeightedSameSideDownvoteMass = 0;
  let commitmentWeightedCrossSideUpvoteMass = 0;
  let commitmentWeightedCrossSideDownvoteMass = 0;
  let explicitTierVotes = 0;
  let nonExplicitTierProvenanceVotes = 0;
  let zeroCommitmentTierVotes = 0;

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
    if (voterId === author.authorId) {
      selfVotes += 1;
      continue;
    }

    if (!author.postPosition || !vote.voterPostPosition) {
      unclassifiedVotes += 1;
      continue;
    }

    const sameSide = vote.voterPostPosition.position === author.postPosition;
    if (sameSide && vote.direction === "upvote") rawSameSideUpvotes += 1;
    else if (sameSide) rawSameSideDownvotes += 1;
    else if (vote.direction === "upvote") rawCrossSideUpvotes += 1;
    else rawCrossSideDownvotes += 1;

    // Tier provenance affects only the separate sensitivity view. A legacy
    // default (even if it stores "life") is not evidence of explicit stake.
    if (vote.voterPostPosition.tierSource !== "explicit_choice") {
      nonExplicitTierProvenanceVotes += 1;
      continue;
    }

    explicitTierVotes += 1;
    const tier = vote.voterPostPosition.tier;
    if (tier === null) {
      // validateSnapshot already prevents this; retain a defensive guard.
      nonExplicitTierProvenanceVotes += 1;
      explicitTierVotes -= 1;
      continue;
    }

    const mass = TIER_COMMITMENT_MASS[tier];
    if (mass === 0) {
      // Mouth remains visible in the raw reception matrix, but has no
      // commitment mass in this separate sensitivity calculation.
      zeroCommitmentTierVotes += 1;
      continue;
    }

    if (sameSide && vote.direction === "upvote") commitmentWeightedSameSideUpvoteMass += mass;
    else if (sameSide) commitmentWeightedSameSideDownvoteMass += mass;
    else if (vote.direction === "upvote") commitmentWeightedCrossSideUpvoteMass += mass;
    else commitmentWeightedCrossSideDownvoteMass += mass;
  }

  const rawClassifiedVotes =
    rawSameSideUpvotes + rawSameSideDownvotes + rawCrossSideUpvotes + rawCrossSideDownvotes;
  const commitmentMass =
    commitmentWeightedSameSideUpvoteMass +
    commitmentWeightedSameSideDownvoteMass +
    commitmentWeightedCrossSideUpvoteMass +
    commitmentWeightedCrossSideDownvoteMass;

  return Object.freeze({
    rawSameSideUpvotes,
    rawSameSideDownvotes,
    rawCrossSideUpvotes,
    rawCrossSideDownvotes,
    rawClassifiedVotes,
    commitmentWeightedSameSideUpvoteMass,
    commitmentWeightedSameSideDownvoteMass,
    commitmentWeightedCrossSideUpvoteMass,
    commitmentWeightedCrossSideDownvoteMass,
    explicitTierVotes,
    nonExplicitTierProvenanceVotes,
    zeroCommitmentTierVotes,
    commitmentMass,
    unclassifiedVotes,
    duplicateVoters,
    selfVotes,
  });
}
