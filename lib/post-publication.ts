export type PostPublicationOutcome =
  | { status: "published"; postId: string }
  | {
      status: "saved-locally";
      postId: string;
      reason:
        | "local-only-build"
        | "guest-session"
        | "shared-posts-disabled"
        | "unsupported-content"
        | "offline"
        | "server-rejected";
      reviewQueued: boolean;
    }
  | {
      status: "needs-review";
      postId: string;
      reason: "identity-unavailable" | "identity-changed" | "publication-unconfirmed";
      reviewQueued: boolean;
    };

export interface PostPublicationNotice {
  title: string;
  description: string;
  variant: "default" | "destructive";
}

/**
 * Translate the result of a post submission into an honest user-facing status.
 * "published" means the API confirmed persistence, not that moderation made
 * public content visible.
 */
export function describePostPublicationOutcome(
  outcome: PostPublicationOutcome,
): PostPublicationNotice {
  if (outcome.status === "published") {
    return {
      title: "Post submitted",
      description: "The server confirmed that your post was saved. Its visibility follows the selected audience and moderation policy.",
      variant: "default",
    };
  }

  if (outcome.status === "needs-review") {
    if (outcome.reason === "identity-unavailable") {
      return {
        title: "Post not submitted",
        description: "Your draft is saved on this device, but your Supabase session could not be verified. Reconnect and check your account before trying again.",
        variant: "destructive",
      };
    }
    if (outcome.reason === "identity-changed") {
      return {
        title: "Post not submitted",
        description: "The active account changed while you were composing. The draft was kept locally and was not sent under another account.",
        variant: "destructive",
      };
    }
    return {
      title: "Submission needs checking",
      description: outcome.reviewQueued
        ? "The request may have reached the server, but MindSpool could not confirm the result. Check before retrying; the draft is retained for review."
        : "The request may have reached the server, but MindSpool could not confirm the result and could not save a review entry. Keep this browser's data and check before retrying.",
      variant: "destructive",
    };
  }

  switch (outcome.reason) {
    case "local-only-build":
      return {
        title: "Saved on this device only",
        description: "This build is in local-only mode. The post was not sent to Supabase or shared with other people.",
        variant: "destructive",
      };
    case "guest-session":
      return {
        title: "Saved on this device only",
        description: "Guest posts stay on this device. Sign in with Supabase before submitting a shared post.",
        variant: "destructive",
      };
    case "shared-posts-disabled":
      return {
        title: "Shared posting is unavailable",
        description: outcome.reviewQueued
          ? "Your draft is saved on this device. Shared publishing is disabled for this release, so nothing was sent to other people."
          : "Your draft is saved on this device, but its review entry could not be saved. Do not clear browser data.",
        variant: "destructive",
      };
    case "unsupported-content":
      return {
        title: "This post cannot be submitted yet",
        description: outcome.reviewQueued
          ? "The draft contains fields or attachments that the current cloud API cannot safely store. The complete draft remains on this device."
          : "The draft remains on this device, but its review entry could not be saved. Do not clear browser data.",
        variant: "destructive",
      };
    case "offline":
      return {
        title: "Saved offline",
        description: outcome.reviewQueued
          ? "You are offline. The draft is saved on this device and has not been published. It requires review before any retry."
          : "The draft is saved on this device, but its review entry could not be saved. Do not clear browser data.",
        variant: "destructive",
      };
    case "server-rejected":
      return {
        title: "Post was not accepted",
        description: outcome.reviewQueued
          ? "The server rejected this submission. Your local draft is retained for review; it was not confirmed as published."
          : "The server rejected this submission and a review entry could not be saved. Your local draft remains on this device.",
        variant: "destructive",
      };
  }
}

import type { Post } from "./types";

export interface PostSubmissionIdentity {
  fingerprint: string;
  id: string;
}

/**
 * Reuse the same server idempotency key when the user retries an unchanged
 * draft. A different payload receives a fresh ID; createdAt is deliberately
 * excluded because the composer rebuilds it on every submit attempt.
 */
export function getPostSubmissionIdentity(
  post: Post,
  previous: PostSubmissionIdentity | null,
): PostSubmissionIdentity {
  const { id, createdAt: _createdAt, localOwnerId: _localOwnerId, ...payload } = post;
  const fingerprint = JSON.stringify(payload);
  if (previous?.fingerprint === fingerprint) return previous;
  return { id, fingerprint };
}
