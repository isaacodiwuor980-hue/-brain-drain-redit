import { describe, expect, test } from "vitest";
import { rankLiveTsrgWindow, type LiveTsrgCandidate, type LiveTsrgVote } from "./live-v1";

const HOUR = 3_600_000;
const START = 1_800_000_000_000;
const tiers = ["mouth", "lunch", "house", "life"] as const;

/** Seeded generator, so every run replays the same usage. */
function rng(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

function world(seed: number) {
  const r = rng(seed);
  const posts: LiveTsrgCandidate[] = Array.from({ length: 50 }, (_, i) => ({
    id: `p${i}`, authorId: `a${Math.floor(r() * 12)}`, topicId: `t${Math.floor(r() * 6)}`,
    createdAt: START - Math.floor(r() * 96) * HOUR, commentCount: 0, repostCount: 0,
  }));
  const votes: LiveTsrgVote[] = posts.flatMap((post) =>
    Array.from({ length: Math.floor(r() * 15) }, (_, v) => ({
      postId: post.id, voterId: `v${v}`, direction: r() < 0.65 ? "agree" as const : "disagree" as const,
      tier: tiers[Math.floor(r() * 4)],
    })));
  return { posts, votes, r };
}

const shuffle = <T,>(items: T[], r: () => number) => [...items].sort(() => r() - 0.5);
const one = (id: string, extra: Partial<LiveTsrgCandidate> = {}): LiveTsrgCandidate =>
  ({ id, authorId: id, topicId: id, createdAt: START, commentCount: 0, repostCount: 0, ...extra });
const vote = (postId: string, voterId: string, direction: "agree" | "disagree", tier: LiveTsrgVote["tier"]) =>
  ({ postId, voterId, direction, tier });
const score = (votes: LiveTsrgVote[]) => rankLiveTsrgWindow([one("x")], votes, new Set(), START)[0].rankingScore;

describe("live TSRG over simulated use", () => {
  test("same data gives the same order, whatever order rows arrive in (200 worlds, 30 days)", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { posts, votes, r } = world(seed);
      const now = START + (seed % 30) * 24 * HOUR;
      const first = rankLiveTsrgWindow(posts, votes, new Set(["t1"]), now);
      const second = rankLiveTsrgWindow(shuffle(posts, r), shuffle(votes, r), new Set(["t1"]), now);
      expect(second.map((p) => p.id)).toEqual(first.map((p) => p.id));
      expect(first).toHaveLength(posts.length);
      expect(first.every((p) => p.rankingScore >= 0 && p.rankingScore <= 1)).toBe(true);
    }
  });

  test("an extra agree never lowers a score and an extra disagree never raises it", () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const { votes } = world(seed);
      const base = votes.filter((v) => v.postId === "p0").map((v) => ({ ...v, postId: "x" }));
      const tier = tiers[seed % 4];
      expect(score([...base, vote("x", "new", "agree", tier)])).toBeGreaterThanOrEqual(score(base) - 1e-12);
      expect(score([...base, vote("x", "new", "disagree", tier)])).toBeLessThanOrEqual(score(base) + 1e-12);
    }
  });

  test("one positive vote beats no votes, and Mouth carries no weight", () => {
    expect(score([vote("x", "v", "agree", "lunch")])).toBeGreaterThan(score([]));
    expect(score([vote("x", "v", "agree", "mouth")])).toBe(score([]));
  });

  test("an identical older post never outranks a newer one", () => {
    for (const days of [1, 7, 30, 365]) {
      const ranked = rankLiveTsrgWindow([one("old", { createdAt: START - days * 24 * HOUR }), one("new")], [], new Set(), START);
      expect(ranked[0].id).toBe("new");
    }
  });

  test("damping applies until it expires, then lifts", () => {
    const posts = [one("flagged", { ringDamping: 0.25, ringUntil: START + HOUR }), one("plain", { createdAt: START - HOUR })];
    const lift = Array.from({ length: 6 }, (_, i) => vote("flagged", `v${i}`, "agree", "life"))
      .concat(Array.from({ length: 3 }, (_, i) => vote("plain", `w${i}`, "agree", "life")));
    expect(rankLiveTsrgWindow(posts, lift, new Set(), START)[0].id).toBe("plain");
    expect(rankLiveTsrgWindow(posts, lift, new Set(), START + 2 * HOUR)[0].id).toBe("flagged");
  });

  test("one author cannot fill the top while others are available", () => {
    const posts = [
      ...Array.from({ length: 8 }, (_, i) => one(`spam${i}`, { authorId: "spammer" })),
      ...Array.from({ length: 8 }, (_, i) => one(`other${i}`, { createdAt: START - 24 * HOUR })),
    ];
    const top = rankLiveTsrgWindow(posts, [], new Set(), START).slice(0, 10);
    expect(top.filter((p) => p.authorId === "spammer")).toHaveLength(2);
  });

  // The ranker alone trusts its input. Damping comes from coordination-detector.ts,
  // which the gated admin scan writes to post_flag_state.
  test("without coordination damping, 20 fake accounts can lift a bad post", () => {
    const genuine = Array.from({ length: 8 }, (_, i) => vote("good", `real${i}`, i < 6 ? "agree" : "disagree", "house"));
    const fake = Array.from({ length: 20 }, (_, i) => vote("bad", `fake${i}`, "agree", "life"));
    const ranked = rankLiveTsrgWindow([one("good"), one("bad")], [...genuine, ...fake], new Set(), START);
    expect(ranked[0].id).toBe("bad");
  });
});
