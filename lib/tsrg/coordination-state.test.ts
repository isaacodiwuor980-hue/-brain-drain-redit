import { describe, expect, it } from "vitest";
import {
  indexCompleteTsrgCoordinationSignals,
  type TsrgCoordinationSignalRow,
} from "./coordination-state";

const row = (
  post_id: string,
  overrides: Partial<TsrgCoordinationSignalRow> = {},
): TsrgCoordinationSignalRow => ({
  post_id,
  brigade_damping: 1,
  brigade_until: null,
  ring_damping: 1,
  ring_until: null,
  ...overrides,
});

describe("TSRG coordination-signal coverage", () => {
  it("indexes complete coordination state for every candidate", () => {
    const indexed = indexCompleteTsrgCoordinationSignals(
      ["post-a", "post-b"],
      [row("post-a", { brigade_damping: 0.4 }), row("post-b", { ring_damping: 0.7 })],
    );
    expect(indexed.size).toBe(2);
    expect(indexed.get("post-a")?.brigade_damping).toBe(0.4);
    expect(indexed.get("post-b")?.ring_damping).toBe(0.7);
  });

  it("rejects missing rows instead of treating missing data as no coordination risk", () => {
    expect(() => indexCompleteTsrgCoordinationSignals(["post-a", "post-b"], [row("post-a")]))
      .toThrow("Incomplete TSRG coordination signals");
  });

  it("rejects duplicate, unexpected and malformed rows", () => {
    expect(() => indexCompleteTsrgCoordinationSignals(["post-a"], [row("post-a"), row("post-a")]))
      .toThrow();
    expect(() => indexCompleteTsrgCoordinationSignals(["post-a"], [row("other-post")]))
      .toThrow();
    expect(() => indexCompleteTsrgCoordinationSignals(["post-a"], [row("post-a", { brigade_damping: 1.1 })]))
      .toThrow();
    expect(() => indexCompleteTsrgCoordinationSignals(["post-a"], [row("post-a", { ring_damping: -0.1 })]))
      .toThrow();
    expect(() => indexCompleteTsrgCoordinationSignals(["post-a"], [
      row("post-a", { brigade_until: "not-a-date" }),
    ])).toThrow();
  });

  it("rejects malformed candidate and row IDs", () => {
    expect(() => indexCompleteTsrgCoordinationSignals([""], [])).toThrow(
      "Invalid TSRG coordination candidate IDs",
    );
    expect(() => indexCompleteTsrgCoordinationSignals(["post-a"], [
      row("bad post id"),
    ])).toThrow();
  });

  it("accepts an empty candidate page only with an empty coordination result", () => {
    expect(indexCompleteTsrgCoordinationSignals([], []).size).toBe(0);
    expect(() => indexCompleteTsrgCoordinationSignals([], [row("post-a")])).toThrow();
  });
});
