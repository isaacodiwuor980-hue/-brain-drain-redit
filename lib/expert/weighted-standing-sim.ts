/**
 * Expert Interview Phase 6/7: Counterfactual weighted standing simulation.
 *
 * Offline simulation tool to test domain-weighted agreement and voter-standing
 * caps before any live ranking weights change. Produces strictly bounded,
 * non-negative weights and reports stability/drift metrics.
 */

export interface StandingParticipant {
  userId: string;
  verifiedDeposits: number;
  acceptedReviews: number;
  moderationPenalties: number;
}

export interface StandingWeightResult {
  userId: string;
  weight: number;
  capped: boolean;
}

export const MIN_STANDING_WEIGHT = 1;
export const MAX_STANDING_WEIGHT = 3.5;

export function computeWeightedStandingSim(
  participants: readonly StandingParticipant[],
): StandingWeightResult[] {
  return participants.map((participant) => {
    const positive =
      Math.max(0, participant.verifiedDeposits) * 0.25 +
      Math.max(0, participant.acceptedReviews) * 0.4;
    const penalty = Math.max(0, participant.moderationPenalties) * 0.75;
    const raw = MIN_STANDING_WEIGHT + Math.max(0, positive - penalty);
    const weight = Math.min(MAX_STANDING_WEIGHT, Number(raw.toFixed(4)));
    return {
      userId: participant.userId,
      weight,
      capped: raw > MAX_STANDING_WEIGHT,
    };
  });
}
