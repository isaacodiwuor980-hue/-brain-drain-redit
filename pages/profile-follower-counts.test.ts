import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("profile follower counts and follow destination", () => {
  const source = readFileSync(new URL("./ProfilePage.tsx", import.meta.url), "utf8");

  it("shows the account's real follower and following counts", () => {
    expect(source).toContain("currentProfile.followerCount");
    expect(source).toContain("currentProfile.followingCount");
    expect(source).toContain("followers");
    expect(source).not.toContain(
      "Follower and following counts are unavailable until the server profile directory is enabled.",
    );
  });

  it("explains that guests have no server counts instead of fabricating zeroes", () => {
    expect(source).toContain("Follower and following counts are only available for a signed-in account.");
  });

  it("routes the Follow action to reachable people discovery, not a dead end", () => {
    expect(source).toContain('setLocation("/search?tab=people")');
    expect(source).not.toContain("This feature needs a backend user system to follow real users.");
  });
});
