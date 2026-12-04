/**
 * Isolated arithmetic prototype, not connected to voting or feed ranking.
 *
 * Tier weights affect the weighted agreement share, but do not pretend that
 * one high-tier vote is several independent people. The Wilson-style
 * lower-bound heuristic uses Kish effective sample size:
 *
 *   n_eff = (sum(weight)^2 / sum(weight^2)) * dampening
 *
 * This prevents a single Life vote from being counted as four independent
 * observations. It is still not calibrated for truth, correlated voters,
 * authority, Sybil resistance, or a 95% factual-confidence claim.
 */
export type AgreementTier = "mouth" | "lunch" | "house" | "life";
export type AgreementVote = {
  /** Stable, trusted voter identity. Duplicate voters are rejected. */
  voterId: string;
  direction: "agree" | "disagree";
  tier: AgreementTier;
  /** Trusted caller-supplied factor in [0.1, 1]; never accept from a client. */
  trust: number;
};

const WEIGHTS: Record<AgreementTier, number> = { mouth: 1, lunch: 2, house: 3, life: 4 };
const Z = 1.96;

export interface AgreementEstimate {
  positiveWeight: number;
  negativeWeight: number;
  /** Share of weighted points in agreement, in the range 0 to 1. */
  weightedShare: number;
  /** Wilson-style lower-bound heuristic, not probability of truth. */
  lowerBound: number;
  /** Number of distinct voter identities in the supplied, trusted input. */
  voteCount: number;
  /** Kish effective sample size after the caller-supplied dampening factor. */
  effectiveSampleSize: number;
}

/**
 * Inputs must come from a trusted and independently deduplicated source.
 * Duplicate voter IDs are rejected again here as a safety check. The caller
 * provides a reviewed dampening factor; this function performs no brigade
 * detection or authority verification.
 *
 * An empty set has no estimate, not zero percent agreement. Invalid input
 * throws rather than silently fabricating a score.
 */
export function estimateWeightedAgreement(votes: readonly AgreementVote[], dampening = 1): AgreementEstimate | null {
  if (!Number.isFinite(dampening) || dampening <= 0 || dampening > 1) {
    throw new RangeError("Dampening must be greater than zero and at most one");
  }

  let positiveWeight = 0;
  let negativeWeight = 0;
  let sumSquaredWeight = 0;
  const voterIds = new Set<string>();

  for (const vote of votes) {
    if (
      !vote ||
      typeof vote.voterId !== "string" ||
      !vote.voterId.trim() ||
      voterIds.has(vote.voterId) ||
      !Object.prototype.hasOwnProperty.call(WEIGHTS, vote.tier) ||
      (vote.direction !== "agree" && vote.direction !== "disagree") ||
      !Number.isFinite(vote.trust) ||
      vote.trust < 0.1 ||
      vote.trust > 1
    ) {
      throw new RangeError("Invalid or duplicate vote");
    }

    voterIds.add(vote.voterId);
    const weight = WEIGHTS[vote.tier] * vote.trust;
    if (!Number.isFinite(weight) || weight <= 0) throw new RangeError("Invalid vote weight");
    if (vote.direction === "agree") positiveWeight += weight;
    else negativeWeight += weight;
    sumSquaredWeight += weight * weight;
  }

  if (votes.length === 0) return null;

  const totalWeight = positiveWeight + negativeWeight;
  if (
    !Number.isFinite(totalWeight) ||
    !Number.isFinite(sumSquaredWeight) ||
    totalWeight <= 0 ||
    sumSquaredWeight <= 0
  ) {
    throw new RangeError("Weighted volume out of range");
  }

  const effectiveSampleSize = (totalWeight * totalWeight / sumSquaredWeight) * dampening;
  if (!Number.isFinite(effectiveSampleSize) || effectiveSampleSize <= 0) {
    throw new RangeError("Effective sample size out of range");
  }

  const weightedShare = positiveWeight / totalWeight;
  const z2 = Z * Z;
  const lowerBound = (
    weightedShare +
    z2 / (2 * effectiveSampleSize) -
    Z * Math.sqrt(
      (weightedShare * (1 - weightedShare) + z2 / (4 * effectiveSampleSize)) /
      effectiveSampleSize,
    )
  ) / (1 + z2 / effectiveSampleSize);

  if (!Number.isFinite(lowerBound)) throw new RangeError("Score out of range");
  return {
    positiveWeight,
    negativeWeight,
    weightedShare,
    lowerBound: Math.max(0, Math.min(1, lowerBound)),
    voteCount: votes.length,
    effectiveSampleSize,
  };
}
