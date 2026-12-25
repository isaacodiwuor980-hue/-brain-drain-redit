import { expect, test } from "vitest";
import { mainBranchNodes } from "./brain-main-nodes";
import { asImportedCopy } from "./brain-import-copy";
import type { Node } from "./types";

const node = (id: string, extra: Partial<Node> = {}): Node => ({ id, brain_id: "b", node_type: "question", ...extra });

test("keeps the main branch, drops drafts and branch IDs", () => {
  const nodes = [node("1", { branch_id: "main-id", if_true_node_id: "2" }), node("2", { branch_id: "main-id" }), node("3", { branch_id: "draft" })];
  const result = mainBranchNodes({ id: "b", root_node_id: "1" }, nodes);
  expect(result.map((n) => n.id)).toEqual(["1", "2"]);
  expect(result.every((n) => n.branch_id === undefined)).toBe(true);
});

test("an imported copy has new IDs and keeps its links", () => {
  const copy = asImportedCopy({ brain: { id: "b", title: "T", root_node_id: "1" } as never, nodes: [node("1", { if_true_node_id: "2" }), node("2")] });
  expect(copy.brain.id).not.toBe("b");
  expect(copy.brain.root_node_id).toBe(copy.nodes[0].id);
  expect(copy.nodes[0].if_true_node_id).toBe(copy.nodes[1].id);
});
