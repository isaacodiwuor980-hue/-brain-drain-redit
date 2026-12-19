import { describe, expect, it } from "vitest";
import { postVoteActionCopy } from "./post-vote-action-copy";

describe("post-vote availability feedback", () => {
  it("tells offline users that connectivity is the blocker", () => {
    expect(
      postVoteActionCopy("upvote", {
        offline: true,
        checking: false,
        available: false,
        requiresAuthentication: false,
        configured: true,
        serviceError: false,
      }),
    ).toEqual({
      label: "Upvote requires internet",
      title: "Connect to vote",
    });
  });

  it("does not mislabel a pending vote-state request as a deployment outage", () => {
    expect(
      postVoteActionCopy("downvote", {
        offline: false,
        checking: true,
        available: true,
        requiresAuthentication: false,
        configured: true,
        serviceError: false,
      }),
    ).toEqual({
      label: "Checking vote availability",
      title: "Checking your current vote",
    });
  });

  it("explains that the current deployment has voting disabled", () => {
    expect(
      postVoteActionCopy("upvote", {
        offline: false,
        checking: false,
        available: false,
        requiresAuthentication: false,
        configured: false,
        serviceError: false,
      }),
    ).toEqual({
      label: "Upvote unavailable in this deployment",
      title: "Voting is not enabled here",
    });
  });

  it("asks signed-out and guest users to authenticate instead of implying a deployment failure", () => {
    expect(
      postVoteActionCopy("upvote", {
        offline: false,
        checking: false,
        available: false,
        requiresAuthentication: true,
        configured: true,
        serviceError: false,
      }),
    ).toEqual({
      label: "Upvote requires sign in",
      title: "Sign in to vote",
    });
  });

  it("reports a service error separately from a deployment gate", () => {
    expect(
      postVoteActionCopy("downvote", {
        offline: false,
        checking: false,
        available: false,
        requiresAuthentication: false,
        configured: true,
        serviceError: true,
      }),
    ).toEqual({
      label: "Voting service temporarily unavailable",
      title: "Try again later",
    });
  });

  it("preserves concise action labels when voting is available", () => {
    expect(
      postVoteActionCopy("downvote", {
        offline: false,
        checking: false,
        available: true,
        requiresAuthentication: false,
        configured: true,
        serviceError: false,
      }),
    ).toEqual({
      label: "Downvote",
    });
  });
});
