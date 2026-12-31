/**
 * How much one account's vote counts, from facts the server holds. This is a
 * brake on throwaway accounts, not a measure of a person's worth.
 */
const DAY = 86_400_000;
export const VOTER_STANDING = {
  /** An account reaches full weight at this age. */
  fullWeightMs: 30 * DAY,
  /** Below this age an account also counts toward the shared newcomer cap. */
  newcomerMs: 7 * DAY,
  minTrust: 0.1,
} as const;

export function voterStanding(
  accountCreatedAt: number | undefined,
  verifiedExpert: boolean,
  now: number,
): { trust: number; newcomer: boolean } {
  if (verifiedExpert) return { trust: 1, newcomer: false };
  // An unknown age gets the least weight, never the benefit of the doubt.
  const age = accountCreatedAt === undefined || !Number.isFinite(accountCreatedAt)
    ? 0
    : Math.max(0, now - accountCreatedAt);
  return {
    trust: Math.min(1, Math.max(VOTER_STANDING.minTrust, age / VOTER_STANDING.fullWeightMs)),
    newcomer: age < VOTER_STANDING.newcomerMs,
  };
}
