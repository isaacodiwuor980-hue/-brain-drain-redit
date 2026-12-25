/** Seeded random scenarios: properties that must hold for any input. */
import { describe, expect, test } from "vitest";
import { rankLiveTsrgWindow, type LiveTsrgCandidate, type LiveTsrgVote } from "./live-v1";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const DAY = 86_400_000;
const tiers = ["mouth", "lunch", "house", "life"] as const;

function scenario(seed: number) {
  let s = seed;
  const rand = (n: number) => { s = (s * 48271) % 2147483647; return s % n; };
  const posts: LiveTsrgCandidate[] = Array.from({ length: 3 + rand(30) }, (_, i) => ({
    id: `p${i}`, authorId: `a${rand(6)}`, topicId: `t${rand(4)}`, createdAt: NOW - rand(20) * DAY - rand(3) * 1000,
    commentCount: rand(50), repostCount: rand(20),
    ...(rand(8) === 0 ? { brigadeDamping: 0.35, brigadeUntil: NOW + DAY } : {}),
  }));
  const votes: LiveTsrgVote[] = [];
  for (const p of posts) {
    for (let v = rand(25); v > 0; v--) {
      votes.push({ postId: p.id, voterId: `u${v}`, direction: rand(3) ? "agree" : "disagree", tier: tiers[rand(4)] });
    }
    if (rand(5) === 0) {
      votes.push({ postId: p.id, voterId: "dup", direction: "agree", tier: "life" }, { postId: p.id, voterId: "dup", direction: "disagree", tier: "life" });
    }
  }
  const followed = new Set(rand(2) ? ["t0"] : []);
  return { posts, votes, followed, rand };
}
const scores = (posts: LiveTsrgCandidate[], votes: LiveTsrgVote[], followed: Set<string>, now = NOW) =>
  new Map(rankLiveTsrgWindow(posts, votes, followed, now).map((r) => [r.id, r.rankingScore]));
const SEEDS = Array.from({ length: 1500 }, (_, i) => i * 7919 + 1);

describe("ranking holds under random input", () => {
  test("input order never changes the result, and scores stay in range", () => {
    for (const seed of SEEDS) {
      const { posts, votes, followed, rand } = scenario(seed);
      const shuffle = <T,>(items: T[]) => items.map((v) => [rand(1e6), v] as const).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
      const first = rankLiveTsrgWindow(posts, votes, followed, NOW);
      expect(rankLiveTsrgWindow(shuffle(posts), shuffle(votes), followed, NOW), `seed ${seed}`).toEqual(first);
      expect(first.every((r) => r.rankingScore >= 0 && r.rankingScore <= 1)).toBe(true);
    }
  });

  test("support never lowers a post, opposition never raises it, Mouth never moves it", () => {
    for (const seed of SEEDS) {
      const { posts, votes, followed } = scenario(seed);
      const id = posts[0].id;
      const before = scores(posts, votes, followed).get(id)!;
      const add = (direction: "agree" | "disagree", tier: (typeof tiers)[number]) =>
        scores(posts, [...votes, { postId: id, voterId: "new", direction, tier }], followed).get(id)!;
      expect(add("agree", "life"), `seed ${seed} agree`).toBeGreaterThanOrEqual(before - 1e-12);
      expect(add("disagree", "life"), `seed ${seed} disagree`).toBeLessThanOrEqual(before + 1e-12);
      expect(add("agree", "mouth"), `seed ${seed} mouth`).toBeCloseTo(before, 12);
    }
  });

  test("over time a score only fades, apart from a damping period ending", () => {
    for (const seed of SEEDS.slice(0, 300)) {
      const { posts, votes, followed } = scenario(seed);
      const free = posts.map((p) => ({ ...p, brigadeUntil: null }));
      let last = scores(free, votes, followed);
      for (const days of [1, 7, 30, 365, 3650]) {
        const next = scores(free, votes, followed, NOW + days * DAY);
        for (const [id, score] of next) expect(score).toBeLessThanOrEqual(last.get(id)! + 1e-12);
        last = next;
      }
    }
  });
});
