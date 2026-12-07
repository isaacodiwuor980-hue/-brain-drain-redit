import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("home feed discovery placement", () => {
  it("keeps people and contact discovery widgets out of the post feed", () => {
    const source = readFileSync(new URL("./HomeFeed.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("PeopleYouMayKnow");
    expect(source).not.toContain("FindFriendsFromContacts");
    expect(source).not.toContain("FindFriendsFromGmail");
  });

  it("routes the Find Friends shortcut to Settings, where discovery lives", () => {
    const source = readFileSync(new URL("../CreateMenu.tsx", import.meta.url), "utf8");
    expect(source).toContain('onClick={() => go("/settings")}');
    expect(source).toContain("Open people discovery in Settings");
    expect(source).not.toContain('onClick={() => go("/")}');
  });
  it("directs sidebar interest discovery to Circles rather than static topic shortcuts", () => {
    const source = readFileSync(new URL("../layout/AppShell.tsx", import.meta.url), "utf8");
    expect(source).toContain("Explore Circles");
    expect(source).toContain('onClick={() => navigate("/community")}');
    expect(source).not.toContain("Popular Topics");
  });

});
