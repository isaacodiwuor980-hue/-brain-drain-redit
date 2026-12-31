import { describe, expect, it } from "vitest";
import { rankLiveTsrgWindow, type LiveTsrgCandidate, type LiveTsrgVote } from "./live-v1";

const NOW = 1_800_000_000_000;
const post = (id: string): LiveTsrgCandidate => ({ id, authorId: `author-${id}`, topicId: "t", createdAt: NOW - 1000, commentCount: 0, repostCount: 0 });
const vote = (postId: string, voterId: string, direction: "agree" | "disagree", extra: Partial<LiveTsrgVote> = {}): LiveTsrgVote =>
  ({ postId, voterId, direction, tier: "house", ...extra });
/** a and b disagree on three other posts. */
const history = ["h1", "h2", "h3"].flatMap((id) => [vote(id, "a", "agree"), vote(id, "b", "disagree")]);
const posts = ["h1", "h2", "h3", "crossed", "onecamp"].map(post);
const score = (votes: LiveTsrgVote[], id: string) =>
  rankLiveTsrgWindow(posts, votes, new Set(), NOW).find((p) => p.id === id)!.rankingScore;

describe("bridging lift", () => {
  const backed = [vote("crossed", "a", "agree"), vote("crossed", "b", "agree"), vote("onecamp", "c", "agree"), vote("onecamp", "d", "agree")];

  it("ranks support from opposing camps above equal one-camp support", () => {
    const votes = [...history, ...backed];
    expect(score(votes, "crossed") - score(votes, "onecamp")).toBeCloseTo(0.02, 10);
  });

  it("gives nothing without shared history, or to newcomers", () => {
    expect(score(backed, "crossed")).toBe(score(backed, "onecamp"));
    const fresh = [...history, ...backed].map((v) => ({ ...v, newcomer: true }));
    expect(score(fresh, "crossed")).toBe(score(fresh, "onecamp"));
  });

  it("cannot be multiplied by one contrarian", () => {
    const many = ["a1", "a2", "a3"].flatMap((id) => [...["h1", "h2", "h3"].map((h) => vote(h, id, "agree")), vote("crossed", id, "agree")]);
    const contrarian = [...["h1", "h2", "h3"].map((h) => vote(h, "b", "disagree")), vote("crossed", "b", "agree")];
    const single = [...many, ...contrarian];
    const without = many;
    const lift = score(single, "crossed") - score(without, "crossed");
    expect(lift).toBeLessThan(0.06);
  });
});
