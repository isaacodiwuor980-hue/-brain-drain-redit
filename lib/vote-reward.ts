/**
 * lib/vote-reward.ts — variable-reward schedule for post vote activation.
 *
 * Restores the LEVER 1 reward roll that was built and shipped previously
 * (see worklog "APEX-OMEGA iteration 2") but lost its wiring in a later
 * refactor: lib/confetti.ts survived, the roll in PostCard did not.
 *
 * Reward tiers (only ACTIVATING an upvote rolls; removing a position or
 * casting a challenge/downvote always gets a flat light haptic so
 * disengagement is never punished):
 *   80% light       — light haptic (upgraded to medium when confetti-style
 *                     effects are suppressed, so the reward is never zero)
 *   15% success     — success haptic
 *    4% celebration — success haptic + amber confetti burst + toast
 *    1% jackpot     — success haptic + gold confetti burst + share toast
 *
 * XP awarding for this roll stays DISABLED: vote rewards are contained
 * (hooks/use-reputation rejects addXPEvent("vote_bonus")) and points UI is
 * paused. Vote analytics are paused too (lib/analytics.ts drops
 * "vote_reward"), so this module emits none. The reward is purely
 * sensoric — haptics, confetti and a toast.
 */

export type VoteRewardTier = "light" | "success" | "celebration" | "jackpot";

/**
 * Roll one vote reward tier. `rand` must return a value in [0, 1)
 * (defaults to Math.random). Thresholds: 80% / 15% / 4% / 1%.
 */
export function rollVoteRewardTier(rand: () => number = Math.random): VoteRewardTier {
  const roll = rand();
  if (roll < 0.8) return "light";
  if (roll < 0.95) return "success";
  if (roll < 0.99) return "celebration";
  return "jackpot";
}
