/**
 * Weighted agreement arithmetic used by the server-side TSRG ranking baseline.
 *
 * Tier confidence is mapped to the product's stated scale:
 *   mouth = 0.00, lunch = 0.33, house = 0.67, life = 1.00.
 *
 * A Mouth reaction is a zero-weight expression, not evidence for or against
 * the claim. It is still validated and participates in voter de-duplication.
 * Higher tiers alter evidence weight, never the number of independent people.
 *
 * The Wilson-style comparison uses total trusted weighted evidence mass:
 *   n_eff = sum(weight) * dampening
 *
 * This avoids a non-monotonic weighting failure where adding a stronger
 * agreeing vote could reduce the lower-bound score. Fractional evidence mass
 * is a ranking convention, not a statistical sample count. The result remains
 * a heuristic; it is not calibrated factual confidence, a truth classifier,
 * or a substitute for independent authority verification.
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

const WEIGHTS: Record<AgreementTier, number> = {
  mouth: 0,
  lunch: 1 / 3,
  house: 2 / 3,
  life: 1,
};
const Z = 1.96;

export interface AgreementEstimate {
  positiveWeight: number;
  negativeWeight: number;
  /** Share of positive weighted points, in the range 0 to 1. */
  weightedShare: number;
  /** Wilson-style lower-bound heuristic, not probability of truth. */
  lowerBound: number;
  /** Number of distinct valid voter identities, including zero-weight Mouth votes. */
  voteCount: number;
  /** Total trusted weighted evidence mass after the caller-supplied dampening factor. */
  effectiveSampleSize: number;
}

/**
 * Inputs must come from a trusted and independently deduplicated source.
 * Duplicate voter IDs are rejected again here as a safety check. The caller
 * provides a reviewed dampening factor; this function performs no brigade
 * detection or authority verification.
 *
 * Empty input, or input containing only Mouth reactions, has no weighted
 * evidence and returns null. Invalid input throws rather than fabricating a
 * score or treating an unknown tier as evidence.
 */
export function estimateWeightedAgreement(
  votes: readonly AgreementVote[],
  dampening = 1,
): AgreementEstimate | null {
  if (!Number.isFinite(dampening) || dampening <= 0 || dampening > 1) {
    throw new RangeError("Dampening must be greater than zero and at most one");
  }

  let positiveWeight = 0;
  let negativeWeight = 0;
  let voteCount = 0;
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
    voteCount += 1;

    const weight = WEIGHTS[vote.tier] * vote.trust;
    if (!Number.isFinite(weight) || weight < 0) {
      throw new RangeError("Invalid vote weight");
    }
    if (weight === 0) continue;

    if (vote.direction === "agree") positiveWeight += weight;
    else negativeWeight += weight;
  }

  const totalWeight = positiveWeight + negativeWeight;
  if (voteCount === 0 || totalWeight === 0) return null;
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    throw new RangeError("Weighted volume out of range");
  }

  // Using total weighted mass preserves monotonicity when an additional
  // independent agreeing vote is added, including a higher confidence tier.
  const effectiveSampleSize = totalWeight * dampening;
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
    voteCount,
    effectiveSampleSize,
  };
}
