import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("home feed discovery placement", () => {
  it("keeps people and contact discovery widgets out of the post feed", () => {
    const source = readFileSync(new URL("./HomeFeed.tsx", import.meta.url), "utf8");
    expect(source).not.toContain("PeopleYouMayKnow");
    expect(source).not.toContain("FindFriendsFromContacts");
    expect(source).not.toContain("FindFriendsFromGmail");
  });

  it("mounts the Phase 3 Daily Top Mutual Matches module directly in the feed", () => {
    const source = readFileSync(new URL("./HomeFeed.tsx", import.meta.url), "utf8");
    expect(source).toContain('import { DailyTopMatches } from "@/feed/DailyTopMatches";');
    expect(source).toContain("<DailyTopMatches />");
    // The component owns its section chrome so a gates-off render leaves no
    // empty bordered wrapper behind in the feed flow.
    expect(source).not.toMatch(/<div[^>]*>\s*<DailyTopMatches\s*\/>\s*<\/div>/);
  });

  it("does not promise people suggestions while Circle-backed discovery is paused", () => {
    const settings = readFileSync(new URL("./SettingsPage.tsx", import.meta.url), "utf8");
    expect(settings).toContain(
      "People suggestions are paused until Circle membership and visibility checks are available.",
    );
    expect(settings).not.toContain(
      "Find people through shared Circles and declared profile interests.",
    );
    expect(settings).not.toContain("Circle-based people suggestions will appear here");
  });

  it("keeps Circle people suggestions paused instead of using legacy topic overlap", () => {
    const card = readFileSync(new URL("../feed/PeopleYouMayKnow.tsx", import.meta.url), "utf8");
    const hooks = readFileSync(new URL("../hooks/use-discover.ts", import.meta.url), "utf8");
    expect(card).toContain("Circle-based people discovery");
    expect(card).toContain("Legacy topic-overlap matching");
    expect(card).not.toContain("useDiscoverByTopics");
    expect(card).not.toContain("shared topic");
    expect(hooks).not.toContain("useDiscoverByTopics");
    expect(hooks).not.toContain("useFollowerCount");
  });

  it("keeps friend finding out of the Create menu; it lives in Settings", () => {
    const menu = readFileSync(new URL("../CreateMenu.tsx", import.meta.url), "utf8");
    expect(menu).not.toContain("Find Friends");
    expect(menu).not.toContain("Find Gmail");
    const settings = readFileSync(new URL("./SettingsPage.tsx", import.meta.url), "utf8");
    expect(settings).not.toContain("FindFriendsFromContacts");
    expect(settings).not.toContain("FindFriendsFromGmail");
  });
  it("directs sidebar interest discovery to Circles rather than static topic shortcuts", () => {
    // The rail moved out of AppShell into layout/DiscoverRail.tsx so its rows can
    // be rendered in a test; the behaviour it must keep is unchanged.
    const rail = readFileSync(new URL("../layout/DiscoverRail.tsx", import.meta.url), "utf8");
    expect(rail).toContain("Explore Circles");
    expect(rail).toContain('onClick={() => onNavigate("/community")}');
    expect(rail).not.toContain("Popular Topics");
    const shell = readFileSync(new URL("../layout/AppShell.tsx", import.meta.url), "utf8");
    expect(shell).toContain("<DiscoverRail onNavigate={navigate} />");
    expect(shell).not.toContain("Popular Topics");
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

  it("uses Circles rather than Topics in global search and the command palette", () => {
    const search = readFileSync(new URL("./SearchPage.tsx", import.meta.url), "utf8");
    expect(search).toContain("matchingCircles");
    expect(search).toContain('value="circles"');
    expect(search).toContain("/community?q=");
    expect(search).not.toContain("matchingTopics");
    expect(search).not.toContain("/topics/");

    const palette = readFileSync(new URL("../ui/command-palette.tsx", import.meta.url), "utf8");
    expect(palette).toContain('label: "Circles", href: "/community"');
    expect(palette).toContain("circleItems");
    expect(palette).not.toContain("useTopics");
    expect(palette).not.toContain("/topics");
  });

  it("prefills Circle search when opened from a search result", () => {
    const source = readFileSync(new URL("../pages/CommunityPage.tsx", import.meta.url), "utf8");
    expect(source).toContain("const routeSearch = useSearch()");
    expect(source).toContain('const routeQuery = routeParams.get("q") ?? ""');
    expect(source).toContain(
      "searchDraft?.routeSearch === routeSearch ? searchDraft.value : routeQuery",
    );
  });

  it("replaces the Home feed Related Topics panel with Circle discovery", () => {
    const home = readFileSync(new URL("./HomeFeed.tsx", import.meta.url), "utf8");
    expect(home).toContain("Explore Circles");
    expect(home).toContain("communities.slice(0, 5)");
    expect(home).toContain("/community?q=");
    expect(home).not.toContain("Related Topics");
    expect(home).not.toContain("recommendedTopics");
    expect(home).not.toContain("handleTopicSelect");
    expect(home).toContain("joinedCircleCount");
  });

  it("uses Circle destinations in every post-composer mode and retains topic IDs only internally", () => {
    const composer = readFileSync(new URL("../feed/PostCreator.tsx", import.meta.url), "utf8");
    expect(composer).toContain("Target Circle");
    expect(composer).toContain('id="question-community"');
    expect(composer).toContain('id="post-community"');
    expect(composer).toContain('id="note-community"');
    expect(composer).not.toContain("Topic Tag");
    expect(composer).not.toContain("question-topic");
    expect(composer).not.toContain("selectedTopicId");
    expect(composer).not.toContain("topicName");
    expect(composer).toContain('topicId: "general"');
    expect(composer).toContain('topicId: "general"');
    expect(composer).not.toContain("selectedQuestion?.topicId");
    expect(composer).not.toContain('topicId: "t1"');
    expect(composer).not.toContain('topicId: "t2"');
    expect(composer).not.toContain('topicId: "t3"');
    expect(composer).not.toContain("topics[0]");
  });

  it("renders Circle attribution instead of legacy Topic badges on posts", () => {
    const card = readFileSync(new URL("../feed/PostCard.tsx", import.meta.url), "utf8");
    expect(card).toContain("post.communityName");
    expect(card).toContain("c/{post.communityName}");
    expect(card).not.toContain("topicName");
    const home = readFileSync(new URL("./HomeFeed.tsx", import.meta.url), "utf8");
    expect(home).not.toContain("topicName=");
    expect(home).toContain("Explore Circles");
  });

  it("discloses that cross-account Circle delivery is paused in every composer mode", () => {
    const composer = readFileSync(new URL("../feed/PostCreator.tsx", import.meta.url), "utf8");
    expect(composer).toContain('id="question-community"');
    expect(composer).toContain('id="note-community"');
    expect(composer).toContain('id="post-community"');
    expect(composer.match(/Shared Circle delivery is paused/g)).toHaveLength(3);
    expect(composer).toContain("This selection is currently a local label.");
    expect(composer).not.toContain("Topic Tag");
    expect(composer).not.toContain("selectedTopicId");
  });
});
