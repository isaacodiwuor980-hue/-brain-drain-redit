import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./PostCard.tsx", import.meta.url), "utf8");

describe("PostCard saved posts", () => {
  it("uses the single saved-posts store instead of rewriting the profile", () => {
    expect(source).toContain("useSavedPosts");
    expect(source).toContain("toggleSaved(post)");
  });

  it("never PATCHes the profile with bookmarks again", () => {
    // The old implementation spread the whole profile into updateProfile; the
    // strict /api/me/profile schema rejects it, so signed-in saves always
    // failed. These assertions keep that regression from coming back.
    expect(source).not.toContain("bookmarkedPostIds: newBookmarkedPostIds");
    expect(source).not.toContain("await updateProfile({ ...profile");
  });

  it("does not promise cross-device sync for saves", () => {
    expect(source).not.toContain("Post bookmarked");
    expect(source).toContain("Saved on this device");
  });
});
