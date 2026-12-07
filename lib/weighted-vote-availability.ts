import { env } from "./env";

/** Client hints only. The API independently enforces all deployment and DB gates. */
export function weightedPostVotingAvailable(): boolean {
  return env.apiEnabled &&
    env.features.sharedPosts &&
    env.features.weightedVoting;
}

export function weightedCommentVotingAvailable(): boolean {
  return env.apiEnabled &&
    env.features.sharedComments &&
    env.features.weightedVoting;
}


/** Select the correct parent-content feature gate for a vote target. */
export function weightedVoteTargetAvailable(targetType: "post" | "comment"): boolean {
  return targetType === "post"
    ? weightedPostVotingAvailable()
    : weightedCommentVotingAvailable();
}
