import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * These surfaces used to present invented people and invented metrics as real
 * product data: a "Suggested Networks" list of fake authors, an "Active
 * Contributors" list of fake online people, a bank of questions attributed to
 * fake experts with fake answer counts, twelve starter posts with fake upvote
 * and comment totals, and a leaderboard of fake users with fake XP. None of
 * them had a data source, so they must not come back.
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const INVENTED_PEOPLE = [
  "Sarah Connor",
  "John Smith",
  "Emma Watson",
  "alice_dev",
  "bob_builder",
  "physics_fan",
  "Alex Rivera",
  "Elena Rostova",
  "Dr. Sarah Chen",
  "Marcus Vance",
  "Kai Takahashi",
];

describe("fabricated content is gone", () => {
  it("the desktop Discover rail shows no invented networks or contributors", () => {
    const rail = read("layout/DiscoverRail.tsx");
    const shell = read("layout/AppShell.tsx");
    for (const name of INVENTED_PEOPLE) {
      expect(rail).not.toContain(name);
      expect(shell).not.toContain(name);
    }
    expect(rail).not.toContain("Suggested Networks");
    expect(rail).not.toContain("Active Contributors");
    // The rail renders real, owner-scoped brains and AppShell delegates to it.
    expect(rail).toContain("useDeviceBrains");
    expect(shell).toContain("<DiscoverRail");
  });

  it("the Answer picker only offers questions that exist in the feed", () => {
    const source = read("feed/PostCreator.tsx");
    expect(source).not.toContain("DEFAULT_COMMUNITY_QUESTIONS");
    for (const name of INVENTED_PEOPLE) {
      expect(source).not.toContain(name);
    }
    expect(source).toContain("No questions to answer yet");
  });

  it("no starter posts are generated for a new account", () => {
    const source = read("lib/cold-start-content.ts");
    expect(source).not.toContain("COLD_START_POSTS");
    expect(source).not.toContain("reactions:");
    expect(source).toContain("shouldShowColdStartBanner");
  });

  it("there is no fabricated leaderboard module left to render", () => {
    expect(existsSync(new URL("../hooks/use-leaderboard.ts", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../profile/LeaderboardModal.tsx", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../lib/cold-start-content.ts", import.meta.url))).toBe(true);
  });
});
