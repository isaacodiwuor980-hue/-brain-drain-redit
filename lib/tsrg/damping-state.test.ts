import { describe, expect, it } from "vitest";
import { indexCompleteTsrgDampingState, type TsrgDampingStateRow } from "./damping-state";

const row = (post_id: string, overrides: Partial<TsrgDampingStateRow> = {}): TsrgDampingStateRow => ({
  post_id,
  brigade_damping: 1,
  brigade_until: null,
  ring_damping: 1,
  ring_until: null,
  ...overrides,
});

describe("TSRG damping-state coverage", () => {
  it("indexes complete state for every candidate", () => {
    const indexed = indexCompleteTsrgDampingState(
      ["post-a", "post-b"],
      [row("post-a", { brigade_damping: 0.4 }), row("post-b", { ring_damping: 0.7 })],
    );
    expect(indexed.size).toBe(2);
    expect(indexed.get("post-a")?.brigade_damping).toBe(0.4);
    expect(indexed.get("post-b")?.ring_damping).toBe(0.7);
  });

  it("rejects missing rows instead of assuming neutral coordination damping", () => {
    expect(() => indexCompleteTsrgDampingState(["post-a", "post-b"], [row("post-a")]))
      .toThrow("Incomplete TSRG moderation state");
  });

  it("rejects duplicate, unexpected and malformed rows", () => {
    expect(() => indexCompleteTsrgDampingState(["post-a"], [row("post-a"), row("post-a")]))
      .toThrow();
    expect(() => indexCompleteTsrgDampingState(["post-a"], [row("other-post")]))
      .toThrow();
    expect(() => indexCompleteTsrgDampingState(["post-a"], [row("post-a", { brigade_damping: 1.1 })]))
      .toThrow();
    expect(() => indexCompleteTsrgDampingState(["post-a"], [row("post-a", { ring_damping: -0.1 })]))
      .toThrow();
    expect(() => indexCompleteTsrgDampingState(["post-a"], [
      row("post-a", { brigade_until: "not-a-date" }),
    ])).toThrow();
  });

  it("accepts an empty candidate page only with an empty damping result", () => {
    expect(indexCompleteTsrgDampingState([], []).size).toBe(0);
    expect(() => indexCompleteTsrgDampingState([], [row("post-a")])).toThrow();
  });
});
