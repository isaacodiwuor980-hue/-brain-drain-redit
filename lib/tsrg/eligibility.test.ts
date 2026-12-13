import { describe, expect, it } from "vitest";
import { evaluateFeedEligibility, type FeedEligibilityInput } from "./eligibility";

function input(overrides: Partial<FeedEligibilityInput> = {}): FeedEligibilityInput {
  return {
    post: {
      authorId: "author",
      visibility: "public",
      circleId: null,
      moderationState: "visible",
      authorState: "active",
    },
    viewer: { id: "viewer", accountState: "active" },
    circleMembership: "inactive",
    blockState: "clear",
    ...overrides,
  };
}

describe("fail-closed TSRG feed eligibility", () => {
  it("allows a public post when all current safety facts are verified", () => {
    expect(evaluateFeedEligibility(input())).toEqual({ eligible: true, reason: "eligible" });
  });

  it("defaults unknown or missing audience to deny", () => {
    expect(evaluateFeedEligibility(input({
      post: { ...input().post, visibility: null },
    })).reason).toBe("unknown_visibility");
  });

  it("keeps existing private posts visible to their owner only", () => {
    const post = { ...input().post, visibility: "private" as const };
    expect(evaluateFeedEligibility(input({ post, viewer: { id: "author", accountState: "active" } })).eligible).toBe(true);
    expect(evaluateFeedEligibility(input({ post })).reason).toBe("private_post");
    expect(evaluateFeedEligibility(input({ post, viewer: { id: null, accountState: "unknown" } })).eligible).toBe(false);
  });

  it("requires an active Circle membership and a valid Circle association", () => {
    const post = { ...input().post, visibility: "circle" as const, circleId: "circle-1" };
    expect(evaluateFeedEligibility(input({ post, circleMembership: "active" })).eligible).toBe(true);
    expect(evaluateFeedEligibility(input({ post, circleMembership: "unknown" })).reason).toBe("circle_membership_required");
    expect(evaluateFeedEligibility(input({ post: { ...post, circleId: null }, circleMembership: "active" })).reason).toBe("invalid_circle_scope");
  });

  it("preserves the author's access to their own Circle post after membership changes", () => {
    const post = { ...input().post, visibility: "circle" as const, circleId: "circle-1" };
    expect(evaluateFeedEligibility(input({
      post,
      viewer: { id: "author", accountState: "active" },
      circleMembership: "inactive",
      blockState: "unknown",
    })).eligible).toBe(true);
  });

  it("denies both directions of blocking and unknown block state", () => {
    for (const blockState of ["blocked", "unknown"] as const) {
      expect(evaluateFeedEligibility(input({ blockState })).reason).toBe("blocked_or_unverified");
    }
  });

  it("denies pending, hidden, deleted and unknown moderation states", () => {
    for (const moderationState of ["pending", "hidden", "deleted", "unknown"] as const) {
      expect(evaluateFeedEligibility(input({
        post: { ...input().post, moderationState },
      })).reason).toBe("not_visible");
    }
  });

  it("denies unavailable authors and viewers before considering ranking", () => {
    expect(evaluateFeedEligibility(input({
      post: { ...input().post, authorState: "suspended" },
    })).reason).toBe("author_unavailable");
    expect(evaluateFeedEligibility(input({
      viewer: { id: "viewer", accountState: "deleted" },
    })).reason).toBe("viewer_unavailable");
  });

  it("does not apply interpersonal block lookup to the owner reading their own post", () => {
    expect(evaluateFeedEligibility(input({
      post: { ...input().post, visibility: "private" },
      viewer: { id: "author", accountState: "active" },
      blockState: "unknown",
    })).eligible).toBe(true);
  });
});
