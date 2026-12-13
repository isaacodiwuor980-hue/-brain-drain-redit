/**
 * Fail-closed eligibility contract for the online TSRG candidate pipeline.
 *
 * This is a pure policy oracle for tests and server orchestration. It is NOT
 * an authorization boundary: production must obtain these facts atomically
 * from the trusted database path before ranking or materializing a snapshot.
 */
export type PostVisibility = "private" | "public" | "circle";
export type ModerationState = "visible" | "pending" | "hidden" | "deleted" | "unknown";
export type AccountState = "active" | "suspended" | "deleted" | "unknown";
export type MembershipState = "active" | "inactive" | "unknown";
export type BlockState = "clear" | "blocked" | "unknown";

export type FeedEligibilityInput = Readonly<{
  post: Readonly<{
    authorId: string;
    visibility: PostVisibility | null;
    circleId: string | null;
    moderationState: ModerationState;
    authorState: AccountState;
  }>;
  viewer: Readonly<{
    id: string | null;
    accountState: AccountState;
  }>;
  circleMembership: MembershipState;
  blockState: BlockState;
}>;

export type FeedEligibilityReason =
  | "eligible"
  | "invalid_identity"
  | "unknown_visibility"
  | "invalid_circle_scope"
  | "not_visible"
  | "author_unavailable"
  | "viewer_unavailable"
  | "blocked_or_unverified"
  | "private_post"
  | "circle_membership_required";

export function evaluateFeedEligibility(input: FeedEligibilityInput): {
  eligible: boolean;
  reason: FeedEligibilityReason;
} {
  const { post, viewer } = input;
  if (!post.authorId || (viewer.id !== null && !viewer.id)) {
    return { eligible: false, reason: "invalid_identity" };
  }
  if (post.visibility !== "private" && post.visibility !== "public" && post.visibility !== "circle") {
    return { eligible: false, reason: "unknown_visibility" };
  }
  if (post.visibility === "circle" ? !post.circleId : post.circleId !== null) {
    return { eligible: false, reason: "invalid_circle_scope" };
  }
  if (post.moderationState !== "visible") {
    return { eligible: false, reason: "not_visible" };
  }
  if (post.authorState !== "active") {
    return { eligible: false, reason: "author_unavailable" };
  }
  if (viewer.id !== null && viewer.accountState !== "active") {
    return { eligible: false, reason: "viewer_unavailable" };
  }

  const isOwner = viewer.id !== null && viewer.id === post.authorId;
  if (!isOwner && viewer.id !== null && input.blockState !== "clear") {
    return { eligible: false, reason: "blocked_or_unverified" };
  }

  if (post.visibility === "private" && !isOwner) {
    return { eligible: false, reason: "private_post" };
  }
  if (post.visibility === "circle" && !isOwner && (!viewer.id || input.circleMembership !== "active")) {
    return { eligible: false, reason: "circle_membership_required" };
  }
  return { eligible: true, reason: "eligible" };
}
