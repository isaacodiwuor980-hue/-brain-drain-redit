import { describe, expect, it } from "vitest";
import { resolveHomeFeedEmptyState } from "./home-feed-state";

describe("home feed empty-state classification", () => {
  it("distinguishes a genuinely empty For You feed from a failed server read", () => {
    expect(resolveHomeFeedEmptyState({
      mode: "foryou",
      postCount: 0,
      feedFailed: false,
    })).toBe("empty");

    expect(resolveHomeFeedEmptyState({
      mode: "foryou",
      postCount: 0,
      feedFailed: true,
    })).toBe("server-unavailable");
  });

  it("keeps the Following empty state only when the server request succeeded", () => {
    expect(resolveHomeFeedEmptyState({
      mode: "following",
      postCount: 0,
      feedFailed: false,
    })).toBe("following-unavailable");

    expect(resolveHomeFeedEmptyState({
      mode: "following",
      postCount: 0,
      feedFailed: true,
    })).toBe("server-unavailable");
  });

  it("does not hide already loaded posts just because a refresh failed", () => {
    expect(resolveHomeFeedEmptyState({
      mode: "foryou",
      postCount: 2,
      feedFailed: true,
    })).toBe("has-posts");
  });
});
