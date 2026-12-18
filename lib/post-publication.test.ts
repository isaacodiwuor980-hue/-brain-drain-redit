import { describe, expect, it } from "vitest";
import { describePostPublicationOutcome, getPostSubmissionIdentity } from "./post-publication";
import type { Post } from "./types";

describe("post publication outcomes", () => {
  it("uses a server-confirmed status only for a confirmed save", () => {
    expect(describePostPublicationOutcome({ status: "published", postId: "p1" })).toEqual({
      title: "Post submitted",
      description: "The server confirmed that your post was saved. Its visibility follows the selected audience and moderation policy.",
      variant: "default",
    });
  });

  it("clearly distinguishes local-only saves from shared submission", () => {
    const notice = describePostPublicationOutcome({
      status: "saved-locally",
      postId: "p1",
      reason: "shared-posts-disabled",
      reviewQueued: true,
    });
    expect(notice.title).toBe("Shared posting is unavailable");
    expect(notice.description).toContain("nothing was sent to other people");
    expect(notice.variant).toBe("destructive");
  });

  it("warns users to check an uncertain server outcome before retrying", () => {
    const notice = describePostPublicationOutcome({
      status: "needs-review",
      postId: "p1",
      reason: "publication-unconfirmed",
      reviewQueued: true,
    });
    expect(notice.title).toBe("Submission needs checking");
    expect(notice.description).toContain("Check before retrying");
  });

  it("does not claim a review entry exists when queue storage failed", () => {
    const notice = describePostPublicationOutcome({
      status: "saved-locally",
      postId: "p1",
      reason: "offline",
      reviewQueued: false,
    });
    expect(notice.description).toContain("review entry could not be saved");
  });
});

describe("post submission identity", () => {
  const draft = {
    id: "first-id",
    userId: "user-a",
    topicId: "general",
    content: "A reproducible draft",
    reactions: {},
    commentCount: 0,
    createdAt: 100,
  } as Post;

  it("reuses the same idempotency key for an unchanged draft despite a new timestamp and generated id", () => {
    const first = getPostSubmissionIdentity(draft, null);
    const retry = getPostSubmissionIdentity({ ...draft, id: "second-id", createdAt: 200 }, first);
    expect(retry).toEqual(first);
  });

  it("uses a new idempotency key when the draft payload changes", () => {
    const first = getPostSubmissionIdentity(draft, null);
    const edited = getPostSubmissionIdentity({ ...draft, id: "second-id", content: "Edited content" }, first);
    expect(edited.id).toBe("second-id");
    expect(edited.fingerprint).not.toBe(first.fingerprint);
  });
});
