import { describe, expect, it } from "vitest";
import { describePostPublicationOutcome } from "./post-publication";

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
    expect(notice.description).toContain("not sent to other people");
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
