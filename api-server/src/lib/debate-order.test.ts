import { describe, expect, it } from "vitest";
import { debateOrder } from "./debate-order";

const row = (id: string, user_id: string) => ({ id, user_id });

describe("debateOrder", () => {
  it("alternates the other side with everyone else, keeping each group's order", () => {
    const ranks = debateOrder(
      [row("a", "same"), row("b", "same"), row("c", "other"), row("d", "other"), row("e", "same")],
      new Set(["other"]),
    );
    expect([...ranks.keys()]).toEqual(["c", "a", "d", "b", "e"]);
  });
});
