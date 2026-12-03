import { describe, expect, it } from "vitest";
import { storiesForOwner } from "./story-owner-scope";

const stories = [
  { id: "own-active", userId: "user-a", expiresAt: 2000 },
  { id: "other-active", userId: "user-b", expiresAt: 2000 },
  { id: "own-expired", userId: "user-a", expiresAt: 900 },
];

describe("local Story owner isolation", () => {
  it("returns only unexpired Stories owned by the active account", () => {
    expect(storiesForOwner(stories, "user-a", 1000)).toEqual([stories[0]]);
    expect(storiesForOwner(stories, "user-b", 1000)).toEqual([stories[1]]);
  });

  it("returns no local Stories while there is no authenticated owner", () => {
    expect(storiesForOwner(stories, null, 1000)).toEqual([]);
    expect(storiesForOwner(stories, undefined, 1000)).toEqual([]);
  });
});
