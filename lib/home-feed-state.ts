export type HomeFeedMode = "foryou" | "following";
export type HomeFeedEmptyState =
  | "has-posts"
  | "server-unavailable"
  | "following-unavailable"
  | "empty";

/**
 * Distinguish a genuinely empty feed from a failed shared-content read.
 * A failure must never be presented as evidence that a new user has no posts.
 */
export function resolveHomeFeedEmptyState(input: {
  mode: HomeFeedMode;
  postCount: number;
  feedFailed: boolean;
}): HomeFeedEmptyState {
  if (input.postCount > 0) return "has-posts";
  if (input.feedFailed) return "server-unavailable";
  if (input.mode === "following") return "following-unavailable";
  return "empty";
}
