/** Votes that should not move a ranking. */
import { describe, expect, test } from "vitest";
import { rankLiveTsrgWindow, type LiveTsrgVote } from "./live-v1";
import { voterStanding } from "./voter-standing";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const DAY = 86_400_000;
const post = (id: string) => ({ id, authorId: `author-${id}`, topicId: "t", createdAt: NOW - DAY, commentCount: 0, repostCount: 0 });
const votes = (postId: string, n: number, ageDays: number, prefix = postId): LiveTsrgVote[] =>
  Array.from({ length: n }, (_, i) => ({
    postId, voterId: `${prefix}${i}`, direction: "agree", tier: "life", ...voterStanding(NOW - ageDays * DAY, false, NOW),
  }));
const support = (all: LiveTsrgVote[], id: string) =>
  rankLiveTsrgWindow([post("a"), post("b")], all, new Set(), NOW).find((r) => r.id === id)!.supportSignal;

describe("self-votes", () => {
  test("an author's own vote changes nothing", () => {
    const own: LiveTsrgVote = { postId: "a", voterId: "author-a", direction: "agree", tier: "life" };
    expect(support([own], "a")).toBe(0.5);
  });
});

describe("throwaway accounts", () => {
  test("five new accounts weigh less than one established one", () => {
    const all = [...votes("a", 5, 0), ...votes("b", 1, 90)];
    expect(support(all, "b")).toBeGreaterThan(support(all, "a"));
  });
  test("more new accounts stop helping", () => {
    expect(support(votes("a", 5000, 0), "a")).toBe(support(votes("a", 200, 0), "a"));
    expect(support(votes("a", 5000, 0), "a")).toBeLessThan(support(votes("a", 4, 90), "a"));
  });
  test("10,000 votes still rank", () => {
    const all = [...votes("a", 10_000, 90), ...votes("b", 2, 90)];
    expect(support(all, "a")).toBeGreaterThan(support(all, "b"));
  });
  test("standing grows with age, and verified experts start full", () => {
    expect(voterStanding(undefined, false, NOW)).toEqual({ trust: 0.1, newcomer: true });
    expect(voterStanding(NOW - 15 * DAY, false, NOW)).toEqual({ trust: 0.5, newcomer: false });
    expect(voterStanding(NOW, true, NOW)).toEqual({ trust: 1, newcomer: false });
  });
});
