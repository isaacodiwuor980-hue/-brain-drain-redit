import { describe, expect, test } from "vitest";
import { detectCoordination, detectDownvoteBursts, type CoordinationVote } from "./coordination-detector";
import { rankLiveTsrgWindow, type LiveTsrgVote } from "./live-v1";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const votes = (postId: string, voters: string[], at: (i: number) => number): CoordinationVote[] =>
  voters.map((voterId, i) => ({ postId, voterId, at: at(i) }));
const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const accounts = (ids: string[], ageDays: number) => ids.map((id) => [id, NOW - ageDays * DAY] as const);

describe("brigade detection", () => {
  test("flags a burst of new accounts, and the flag changes the ranking", () => {
    const fake = names("fake", 20);
    const flags = detectCoordination({
      upvotes: votes("bad", fake, (i) => NOW - HOUR + i * 60_000),
      accountCreatedAt: new Map(accounts(fake, 1)),
      authorByPost: new Map([["bad", "attacker"]]),
      now: NOW,
    });
    const brigade = flags.get("bad")?.brigade;
    expect(brigade?.damping).toBe(0.35);

    const post = (id: string) => ({ id, authorId: `a-${id}`, topicId: "t", createdAt: NOW, commentCount: 0, repostCount: 0 });
    const good: LiveTsrgVote[] = names("real", 8).map((voterId, i) => ({ postId: "good", voterId, direction: i < 6 ? "agree" : "disagree", tier: "house" }));
    const bad: LiveTsrgVote[] = fake.map((voterId) => ({ postId: "bad", voterId, direction: "agree", tier: "life" }));
    const ranked = rankLiveTsrgWindow(
      [post("good"), { ...post("bad"), brigadeDamping: brigade!.damping, brigadeUntil: brigade!.until }],
      [...good, ...bad], new Set(), NOW,
    );
    expect(ranked[0].id).toBe("good");
  });

  test("leaves a viral post from established accounts alone", () => {
    const fans = names("fan", 40);
    const flags = detectCoordination({
      upvotes: votes("viral", fans, (i) => NOW - HOUR + i * 60_000),
      accountCreatedAt: new Map(accounts(fans, 200)),
      authorByPost: new Map([["viral", "writer"]]),
      now: NOW,
    });
    expect(flags.size).toBe(0);
  });

  test("new accounts cannot drag down a post that already has wide support", () => {
    const fans = names("fan", 40);
    const fake = names("fake", 15);
    const flags = detectCoordination({
      upvotes: [...votes("rival", fans, (i) => NOW - 3 * DAY + i * HOUR), ...votes("rival", fake, (i) => NOW - HOUR + i * 60_000)],
      accountCreatedAt: new Map([...accounts(fans, 300), ...accounts(fake, 1)]),
      authorByPost: new Map([["rival", "writer"]]), now: NOW,
    });
    expect(flags.size).toBe(0);
  });

  test("an old burst has expired", () => {
    const fake = names("fake", 20);
    const flags = detectCoordination({
      upvotes: votes("bad", fake, () => NOW - 3 * DAY),
      accountCreatedAt: new Map(accounts(fake, 4)),
      authorByPost: new Map(), now: NOW,
    });
    expect(flags.size).toBe(0);
  });
});

describe("ring detection", () => {
  const run = (authorOf: (post: number) => string) => {
    const ring = names("r", 9);
    const posts = names("p", 6);
    return detectCoordination({
      // Spread over days so this cannot be a burst.
      upvotes: posts.flatMap((p, k) => votes(p, ring, (i) => NOW - (k + 1) * DAY + i * 2 * HOUR)),
      accountCreatedAt: new Map(accounts(ring, 300)),
      authorByPost: new Map(posts.map((p, i) => [p, authorOf(i)])),
      now: NOW,
    });
  };

  test("flags accounts that keep lifting the same two authors", () => {
    const flags = run((i) => (i % 2 ? "x" : "y"));
    expect(flags.size).toBe(6);
    expect(flags.get("p0")?.ring?.damping).toBe(0.6);
  });

  test("does not flag a friend group whose votes span many authors", () => {
    expect(run((i) => `author${i}`).size).toBe(0);
  });
});

describe("downvote pile-on review", () => {
  const fake = names("fake", 20);
  const burst = (at = NOW - HOUR) => votes("victim", fake, (i) => at + i * 60_000);

  test("lists a burst of new-account downvotes", () => {
    expect(detectDownvoteBursts({ downvotes: burst(), accountCreatedAt: new Map(accounts(fake, 1)), now: NOW }))
      .toMatchObject([{ postId: "victim", burstVotes: 20, newAccountShare: 1 }]);
  });

  test("ignores established accounts, old bursts and small groups", () => {
    const young = new Map(accounts(fake, 1));
    expect(detectDownvoteBursts({ downvotes: burst(), accountCreatedAt: new Map(accounts(fake, 200)), now: NOW })).toEqual([]);
    expect(detectDownvoteBursts({ downvotes: burst(NOW - 3 * DAY), accountCreatedAt: new Map(accounts(fake, 4)), now: NOW })).toEqual([]);
    expect(detectDownvoteBursts({ downvotes: burst().slice(0, 9), accountCreatedAt: young, now: NOW })).toEqual([]);
  });
});
