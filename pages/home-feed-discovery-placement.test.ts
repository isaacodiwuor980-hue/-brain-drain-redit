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

  it("redirects legacy Topics URLs to Circles instead of rendering old topic pages", () => {
    const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
    expect(app).toContain('<Route path="/topics"><LegacyTopicsRedirect /></Route>');
    expect(app).toContain('<Route path="/topics/:id"><LegacyTopicsRedirect /></Route>');
    expect(app).toContain('setLocation("/community")');
    expect(app).not.toContain("component={TopicsPage}");
    expect(app).not.toContain("component={TopicDetailPage}");
  });

  it("replaces the Library Saved Topics tab with a Circles destination", () => {
    const library = readFileSync(new URL("./LibraryPage.tsx", import.meta.url), "utf8");
    expect(library).toContain('value="circles"');
    expect(library).toContain("Explore Circles");
    expect(library).toContain('href="/community"');
    expect(library).not.toContain("SavedTopicsTab");
    expect(library).not.toContain("Saved Topics");
  });

  it("removes obsolete Topics prefetching and nested back navigation", () => {
    const shell = readFileSync(new URL("../layout/AppShell.tsx", import.meta.url), "utf8");
    expect(shell).not.toContain('"/topics": () => import');
    expect(shell).not.toContain('"/topics/:id": () => import');
    expect(shell).not.toContain("Back to Topics");
  });

});
