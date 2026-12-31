import { describe, expect, it } from "vitest";
import { rankLiveTsrgWindow, type LiveTsrgCandidate, type LiveTsrgVote } from "./live-v1";

const now = Date.parse("2026-12-04T12:00:00.000Z");
function candidate(id: string, overrides: Partial<LiveTsrgCandidate> = {}): LiveTsrgCandidate {
  return {
    id,
    authorId: `author-${id}`,
    topicId: "topic-a",
    createdAt: now - 60 * 60 * 1000,
    commentCount: 0,
    repostCount: 0,
    ...overrides,
  };
}
function vote(postId: string, voterId: string, direction: "agree" | "disagree", tier: "mouth" | "lunch" | "house" | "life" = "life"): LiveTsrgVote {
  return { postId, voterId, direction, tier };
}

describe("server-side TSRG v1 baseline", () => {
  it("prefers stronger explicit agreement over an otherwise identical down-only post", () => {
    const candidates = [candidate("supported"), candidate("opposed")];
    const votes = [
      vote("supported", "voter-1", "agree"),
      vote("supported", "voter-2", "agree"),
      vote("supported", "voter-3", "agree"),
      vote("opposed", "voter-4", "disagree"),
      vote("opposed", "voter-5", "disagree"),
      vote("opposed", "voter-6", "disagree"),
    ];
    const ranked = rankLiveTsrgWindow(candidates, votes, new Set(), now);
    expect(ranked.map((item) => item.id)).toEqual(["supported", "opposed"]);
    expect(ranked[0].rankingScore).toBeGreaterThan(ranked[1].rankingScore);
    expect(ranked[0].supportSignal).toBeGreaterThan(ranked[1].supportSignal);
    expect("quality" in ranked[0]).toBe(false);
  });

  it("keeps a new post eligible instead of treating no evidence as a factual failure", () => {
    const ranked = rankLiveTsrgWindow([candidate("no-votes")], [], new Set(), now);
    expect(ranked[0].explicitVoteCount).toBe(0);
    expect(ranked[0].supportSignal).toBe(0.5);
    expect(ranked[0].rankingScore).toBeGreaterThan(0);
    expect("quality" in ranked[0]).toBe(false);
  });

  it("keeps unknown evidence neutral and ranks positive/negative evidence symmetrically", () => {
    const noEvidence = rankLiveTsrgWindow([candidate("unknown")], [], new Set(), now)[0];
    const onePositiveLife = rankLiveTsrgWindow(
      [candidate("positive")],
      [vote("positive", "one-positive-voter", "agree", "life")],
      new Set(),
      now,
    )[0];
    const oneNegativeLife = rankLiveTsrgWindow(
      [candidate("negative")],
      [vote("negative", "one-negative-voter", "disagree", "life")],
      new Set(),
      now,
    )[0];

    expect(noEvidence.supportSignal).toBe(0.5);
    expect(onePositiveLife.supportSignal).toBeCloseTo(0.6032716457369465, 12);
    expect(oneNegativeLife.supportSignal).toBeCloseTo(0.39672835426305353, 12);
    expect(onePositiveLife.supportSignal).toBeGreaterThan(noEvidence.supportSignal);
    expect(oneNegativeLife.supportSignal).toBeLessThan(noEvidence.supportSignal);
    expect(onePositiveLife.supportSignal + oneNegativeLife.supportSignal).toBeCloseTo(1, 12);
    expect(onePositiveLife.rankingScore).toBeGreaterThan(noEvidence.rankingScore);
    expect(oneNegativeLife.rankingScore).toBeLessThan(noEvidence.rankingScore);
  });

  it("uses explicit followed topics as relevance and ignores stale/expired damping", () => {
    const followed = candidate("followed", { topicId: "followed" });
    const other = candidate("other", { topicId: "other" });
    const scores = rankLiveTsrgWindow([other, followed], [], new Set(["followed"]), now);
    expect(scores[0].id).toBe("followed");
    const expiredDamping = rankLiveTsrgWindow([
      candidate("expired", { brigadeDamping: 0, brigadeUntil: now - 1 }),
      candidate("neutral"),
    ], [], new Set(), now);
    expect(expiredDamping.find((item) => item.id === "expired")?.rankingScore)
      .toBe(expiredDamping.find((item) => item.id === "neutral")?.rankingScore);
  });

  it("keeps a candidate's score stable when cursor-page composition changes", () => {
    const target = candidate("target", { commentCount: 5, repostCount: 2 });
    const alone = rankLiveTsrgWindow([target], [], new Set(), now)
      .find((item) => item.id === "target")!;
    const withHighEngagementPeer = rankLiveTsrgWindow([
      target,
      candidate("high-engagement", { commentCount: 50_000, repostCount: 20_000 }),
    ], [], new Set(), now).find((item) => item.id === "target")!;

    expect(withHighEngagementPeer.rankingScore).toBe(alone.rankingScore);
  });

  it("excludes dual-direction voter rows from the evidence and records ambiguity", () => {
    const ranked = rankLiveTsrgWindow(
      [candidate("mixed")],
      [
        vote("mixed", "dual", "agree"),
        vote("mixed", "dual", "disagree"),
        vote("mixed", "clean", "agree", "house"),
      ],
      new Set(),
      now,
    );
    expect(ranked[0].explicitVoteCount).toBe(1);
    expect(ranked[0].ambiguousVoteCount).toBe(2);
  });

  it("applies only active server-provided coordination-risk dampening", () => {
    const ranked = rankLiveTsrgWindow([
      candidate("flagged", { brigadeDamping: 0.1, brigadeUntil: now + 60_000 }),
      candidate("normal"),
    ], [vote("flagged", "a", "agree"), vote("normal", "b", "agree")], new Set(), now);
    expect(ranked[0].id).toBe("normal");
    const expired = rankLiveTsrgWindow([
      candidate("expired", { brigadeDamping: 0.1, brigadeUntil: now - 60_000 }),
      candidate("normal"),
    ], [], new Set(), now);
    expect(expired.find((item) => item.id === "expired")?.rankingScore)
      .toBe(expired.find((item) => item.id === "normal")?.rankingScore);
  });

  it("limits consecutive author and topic concentration when alternatives exist", () => {
    // Six posts from one author plus eight independent authors gives
    // enough eligible candidates to fill a ten-item page without backfill.
    const candidates = Array.from({ length: 14 }, (_, index) =>
      candidate(`p-${index}`, {
        authorId: index < 6 ? "same-author" : `author-${index}`,
        topicId: index < 7 ? "same-topic" : `topic-${index}`,
        createdAt: now - index * 1000,
      }),
    );
    const ranked = rankLiveTsrgWindow(candidates, [], new Set(), now);
    const firstTen = ranked.slice(0, 10);
    const authorCounts = new Map<string, number>();
    const topicCounts = new Map<string, number>();
    for (const item of firstTen) {
      authorCounts.set(item.authorId, (authorCounts.get(item.authorId) ?? 0) + 1);
      topicCounts.set(item.topicId, (topicCounts.get(item.topicId) ?? 0) + 1);
    }
    expect(authorCounts.get("same-author")).toBeLessThanOrEqual(2);
    expect(topicCounts.get("same-topic")).toBeLessThanOrEqual(4);
  });

  it("rejects malformed author, topic and voter identifiers", () => {
    expect(() => rankLiveTsrgWindow([
      candidate("post", { authorId: " " }),
    ], [], new Set(), now)).toThrow("Invalid TSRG candidate");
    expect(() => rankLiveTsrgWindow([
      candidate("post", { topicId: "topic with spaces" }),
    ], [], new Set(), now)).toThrow("Invalid TSRG candidate");
    expect(() => rankLiveTsrgWindow(
      [candidate("post")],
      [vote("post", " voter-with-padding ", "agree")],
      new Set(),
      now,
    )).toThrow("Invalid TSRG vote");
    expect(() => rankLiveTsrgWindow(
      [candidate("post")],
      [vote("post", "", "agree")],
      new Set(),
      now,
    )).toThrow("Invalid TSRG vote");
  });

  it("rejects malformed candidate and vote inputs", () => {
    expect(() => rankLiveTsrgWindow([candidate("bad id")], [], new Set(), now)).toThrow();
    expect(() => rankLiveTsrgWindow([candidate("post")], [
      vote("missing-post", "voter", "agree"),
    ], new Set(), now)).toThrow();
  });
  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    "rejects malformed coordination-damping expiry timestamps (%s)",
    (invalidExpiry) => {
      expect(() => rankLiveTsrgWindow([
        candidate("bad-brigade-expiry", { brigadeUntil: invalidExpiry }),
      ], [], new Set(), now)).toThrow("Invalid TSRG candidate");
      expect(() => rankLiveTsrgWindow([
        candidate("bad-ring-expiry", { ringUntil: invalidExpiry }),
      ], [], new Set(), now)).toThrow("Invalid TSRG candidate");
    },
  );

});
