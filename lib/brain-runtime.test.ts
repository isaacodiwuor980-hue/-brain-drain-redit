import { describe, expect, it } from "vitest";
import type { Node } from "./types";
import { resolveBranchDecision, resolveStartNodeId } from "./brain-runtime";

function makeNode(overrides: Partial<Node> & { id: string }): Node {
  return {
    brain_id: "brain-1",
    node_type: "question",
    question_text: `Node ${overrides.id}`,
    if_true_node_id: null,
    if_false_node_id: null,
    position: { x: 0, y: 0 },
    ...overrides,
  };
}

describe("brain-runtime navigation helpers", () => {
  it("falls back when preferred root is null or points to a deleted node", () => {
    const outcome = makeNode({ id: "out-1", node_type: "outcome" });
    const q1 = makeNode({ id: "q-1", node_type: "question" });
    expect(resolveStartNodeId([], "q-1")).toBeNull();
    expect(resolveStartNodeId([outcome, q1], null)).toBe("q-1");
    expect(resolveStartNodeId([outcome, q1], "deleted-root")).toBe("q-1");
    expect(resolveStartNodeId([outcome], "deleted-root")).toBe("out-1");
    expect(resolveStartNodeId([outcome, q1], "out-1")).toBe("out-1");
  });

  it("distinguishes unwired branches, dangling target IDs, and valid transitions", () => {
    const q1 = makeNode({ id: "q-1", if_true_node_id: "q-2", if_false_node_id: "ghost" });
    const q2 = makeNode({ id: "q-2", node_type: "outcome" });
    const qUnwired = makeNode({ id: "q-3", if_true_node_id: null, if_false_node_id: null });

    expect(resolveBranchDecision([q1, q2], q1, true)).toEqual({
      status: "ok",
      nextNodeId: "q-2",
      nextNode: q2,
    });
    expect(resolveBranchDecision([q1, q2], q1, false)).toEqual({
      status: "missing_target",
      nextNodeId: "ghost",
    });
    expect(resolveBranchDecision([q1, q2, qUnwired], qUnwired, true)).toEqual({
      status: "unwired",
      nextNodeId: null,
    });
  });
});
