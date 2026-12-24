/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it } from "vitest";
import {
  LEGACY_RECENT_SEARCHES_KEY,
  clearRecentSearches,
  loadRecentSearches,
  normalizeRecentSearches,
  parseRecentSearches,
  recentSearchesKey,
  saveRecentSearches,
} from "./recent-searches";

beforeEach(() => localStorage.clear());

describe("owner-scoped recent searches", () => {
  it("accepts only bounded non-empty strings", () => {
    expect(normalizeRecentSearches([" first ", "", 4, null, "x".repeat(201), "second"]))
      .toEqual(["first", "second"]);
    expect(normalizeRecentSearches({ query: "private" })).toEqual([]);
    expect(parseRecentSearches("not json")).toEqual([]);
    expect(parseRecentSearches(JSON.stringify({ query: "private" }))).toEqual([]);
  });

  it("stores separate account lists and removes the legacy browser-wide key", () => {
    localStorage.setItem(LEGACY_RECENT_SEARCHES_KEY, JSON.stringify(["legacy-private"]));
    expect(saveRecentSearches("owner-a", ["alpha", "alpha", "beta"])).toEqual(["alpha", "beta"]);
    saveRecentSearches("owner-b", ["other"]);
    expect(localStorage.getItem(LEGACY_RECENT_SEARCHES_KEY)).toBeNull();
    expect(loadRecentSearches("owner-a")).toEqual(["alpha", "beta"]);
    expect(loadRecentSearches("owner-b")).toEqual(["other"]);
    expect(loadRecentSearches(null)).toEqual([]);
    expect(localStorage.getItem(recentSearchesKey("owner-a"))).not.toContain("legacy-private");
  });

  it("clears one account without erasing another account's history", () => {
    saveRecentSearches("owner-a", ["alpha"]);
    saveRecentSearches("owner-b", ["beta"]);
    clearRecentSearches("owner-a");
    expect(loadRecentSearches("owner-a")).toEqual([]);
    expect(loadRecentSearches("owner-b")).toEqual(["beta"]);
  });
});
