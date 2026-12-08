import { env } from "./env";

/** Client hints only. The API independently enforces all deployment and DB gates. */
export function weightedPostVotingAvailable(): boolean {
  return env.apiEnabled &&
    env.features.sharedPosts &&
    env.features.weightedVoting;
}

/**
 * The generic weighted-vote protocol is never valid for comments.
 * Binary comment voting requires its own API and storage contract.
 */
export function weightedCommentVotingAvailable(): boolean {
  return false;
}

/** Select the correct parent-content feature gate for a vote target. */
export function weightedVoteTargetAvailable(targetType: "post" | "comment"): boolean {
  return targetType === "post"
    ? weightedPostVotingAvailable()
    : weightedCommentVotingAvailable();
}
