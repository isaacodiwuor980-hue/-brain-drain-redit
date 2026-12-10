import { describe, expect, it } from "vitest";
import { expiredStoryIds, storiesForOwner } from "./story-owner-scope";

const stories = [
  { id: "own-active", userId: "user-a", expiresAt: 2000 },
  { id: "other-active", userId: "user-b", expiresAt: 2000 },
  { id: "own-expired", userId: "user-a", expiresAt: 900 },
  { id: "other-expired", userId: "user-b", expiresAt: 1000 },
  { id: "invalid-expiry", userId: "user-a", expiresAt: Number.NaN },
];

describe("local Story owner isolation and expiry", () => {
  it("returns only finite, unexpired Stories owned by the active account", () => {
    expect(storiesForOwner(stories, "user-a", 1000)).toEqual([stories[0]]);
    expect(storiesForOwner(stories, "user-b", 1000)).toEqual([stories[1]]);
  });

  it("returns no local Stories while there is no authenticated owner", () => {
    expect(storiesForOwner(stories, null, 1000)).toEqual([]);
    expect(storiesForOwner(stories, undefined, 1000)).toEqual([]);
  });

  it("marks expired and invalid-expiry rows for durable local deletion", () => {
    expect(expiredStoryIds(stories, 1000)).toEqual([
      "own-expired",
      "other-expired",
      "invalid-expiry",
    ]);
  });

  it("does not expire a Story until its expiry timestamp has been reached", () => {
    expect(expiredStoryIds([stories[0]], 1999)).toEqual([]);
    expect(expiredStoryIds([stories[0]], 2000)).toEqual(["own-active"]);
  });
});
