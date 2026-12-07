import { describe, expect, it } from "vitest";
import { indexCompleteTsrgModerationState, type TsrgModerationStateRow } from "./moderation-state";

const row = (post_id: string, overrides: Partial<TsrgModerationStateRow> = {}): TsrgModerationStateRow => ({
  post_id,
  brigade_damping: 1,
  brigade_until: null,
  ring_damping: 1,
  ring_until: null,
  ...overrides,
});

describe("TSRG moderation-state coverage", () => {
  it("indexes complete state for every candidate", () => {
    const indexed = indexCompleteTsrgModerationState(
      ["post-a", "post-b"],
      [row("post-a", { brigade_damping: 0.4 }), row("post-b", { ring_damping: 0.7 })],
    );
    expect(indexed.size).toBe(2);
    expect(indexed.get("post-a")?.brigade_damping).toBe(0.4);
    expect(indexed.get("post-b")?.ring_damping).toBe(0.7);
  });

  it("rejects missing rows instead of assuming neutral moderation", () => {
    expect(() => indexCompleteTsrgModerationState(["post-a", "post-b"], [row("post-a")]))
      .toThrow("Incomplete TSRG moderation state");
  });

  it("rejects duplicate, unexpected and malformed rows", () => {
    expect(() => indexCompleteTsrgModerationState(["post-a"], [row("post-a"), row("post-a")]))
      .toThrow();
    expect(() => indexCompleteTsrgModerationState(["post-a"], [row("other-post")]))
      .toThrow();
    expect(() => indexCompleteTsrgModerationState(["post-a"], [row("post-a", { brigade_damping: 1.1 })]))
      .toThrow();
    expect(() => indexCompleteTsrgModerationState(["post-a"], [row("post-a", { ring_damping: -0.1 })]))
      .toThrow();
    expect(() => indexCompleteTsrgModerationState(["post-a"], [
      row("post-a", { brigade_until: "not-a-date" }),
    ])).toThrow();
  });

  it("accepts an empty candidate page only with an empty moderation result", () => {
    expect(indexCompleteTsrgModerationState([], []).size).toBe(0);
    expect(() => indexCompleteTsrgModerationState([], [row("post-a")])).toThrow();
  });
});
