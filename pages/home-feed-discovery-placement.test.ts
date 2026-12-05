import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("home feed discovery placement", () => {
  it("keeps people and contact discovery widgets out of the post feed", () => {
    const source = readFileSync(new URL("./HomeFeed.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("PeopleYouMayKnow");
    expect(source).not.toContain("FindFriendsFromContacts");
    expect(source).not.toContain("FindFriendsFromGmail");
  });
});
