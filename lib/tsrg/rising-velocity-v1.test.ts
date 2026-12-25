import { describe, expect, it } from "vitest";
import { computeRisingVelocity } from "./rising-velocity-v1";

const now = 1_760_000_000_000;

describe("rising-velocity-v1", () => {
  it("prevents single-actor or author comment spam from qualifying for Rising", () => {
    const spam = computeRisingVelocity({
      postId: "p1",
      authorId: "a1",
      postCreatedAtMs: now - 30 * 60 * 1000,
      nowMs: now,
      events: [
        { actorId: "a1", kind: "comment", occurredAtMs: now - 5_000 },
        { actorId: "u1", kind: "comment", occurredAtMs: now - 4_000 },
        { actorId: "u1", kind: "comment", occurredAtMs: now - 3_000 },
        { actorId: "u1", kind: "repost", occurredAtMs: now - 2_000 },
        { actorId: "u1", kind: "vote", occurredAtMs: now - 1_000 },
      ],
    });
    expect(spam).toEqual({
      postId: "p1",
      uniqueActorCount: 1,
      risingQualified: false,
      risingScore: null,
    });
  });

  it("ranks fresher multi-actor bursts above older engagement", () => {
    const fresh = computeRisingVelocity({
      postId: "p-fresh",
      authorId: "a1",
      postCreatedAtMs: now - 2 * 60 * 60 * 1000,
      nowMs: now,
      events: [
        { actorId: "u1", kind: "comment", occurredAtMs: now - 60_000 },
        { actorId: "u2", kind: "vote", occurredAtMs: now - 30_000 },
        { actorId: "u3", kind: "comment", occurredAtMs: now - 10_000 },
      ],
    });
    const stale = computeRisingVelocity({
      postId: "p-stale",
      authorId: "a1",
      postCreatedAtMs: now - 10 * 60 * 60 * 1000,
      nowMs: now,
      events: [
        { actorId: "u1", kind: "comment", occurredAtMs: now - 4 * 60 * 60 * 1000 },
        { actorId: "u2", kind: "vote", occurredAtMs: now - 4 * 60 * 60 * 1000 },
        { actorId: "u3", kind: "comment", occurredAtMs: now - 4 * 60 * 60 * 1000 },
      ],
    });

    expect(fresh.risingQualified).toBe(true);
    expect(stale.risingQualified).toBe(true);
    expect(fresh.risingScore!).toBeGreaterThan(stale.risingScore!);
    expect(fresh.risingScore!).toBeLessThanOrEqual(1);
  });
});
