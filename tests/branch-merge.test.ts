import { describe, expect, it } from "vitest";
import { computeMergePlan } from "../lib/branch-merge";
import type { Node } from "../lib/types";

const node = (id: string, text: string, origin?: string): Node => ({
  id,
  brain_id: "b1",
  node_type: "question",
  question_text: text,
  ...(origin ? { forked_from_node_id: origin } : {}),
});

describe("local branch merge planning (Pull Requests settings)", () => {
  const main = [node("m1", "main one"), node("m2", "main two")];
  const branch = [
    node("x1", "branch edit of m1", "m1"),
    node("x2", "brand new node"),
    node("x3", "branch edit of missing", "gone"),
  ];

  it("squash replaces main wholesale and reports what is dropped", () => {
    const plan = computeMergePlan(main, branch, "squash");
    expect(plan.nodes.map((n) => n.id).sort()).toEqual(["x1", "x2", "x3"]);
    expect(plan.updated).toBe(1); // x1 matched m1
    expect(plan.added).toBe(2);
    expect(plan.kept).toBe(1); // m2 is main-only and gets dropped
  });

  it("combined merge keeps main-only nodes, lands branch edits on their originals, appends new nodes", () => {
    const plan = computeMergePlan(main, branch, "merge-commits");
    const byId = new Map(plan.nodes.map((n) => [n.id, n]));
    expect(byId.get("m1")?.question_text).toBe("branch edit of m1"); // branch wins on the same node
    expect(byId.get("m2")?.question_text).toBe("main two"); // main-only kept
    expect(byId.has("x2")).toBe(true); // new node appended
    expect(byId.has("x3")).toBe(true); // origin gone → appended
    expect(plan.updated).toBe(1);
    expect(plan.kept).toBe(1);
    expect(plan.added).toBe(2);
  });

  it("rebase produces the combined content too (records differ in the hook, not the plan)", () => {
    const a = computeMergePlan(main, branch, "merge-commits");
    const b = computeMergePlan(main, branch, "rebase");
    expect(b.nodes.map((n) => n.id).sort()).toEqual(a.nodes.map((n) => n.id).sort());
  });

  it("clears branch scoping so merged nodes live on the default branch", () => {
    const plan = computeMergePlan(
      main,
      [{ ...node("x1", "e", "m1"), branch_id: "br1" }],
      "merge-commits",
    );
    expect(plan.nodes.every((n) => n.branch_id === undefined)).toBe(true);
  });

  it("never produces negative kept counts when multiple branch nodes share an origin in squash", () => {
    const plan = computeMergePlan(
      main,
      [node("x1", "split A", "m1"), node("x2", "split B", "m1"), node("x3", "split C", "m1")],
      "squash",
    );
    expect(plan.matched).toBe(1);
    expect(plan.updated).toBe(1);
    expect(plan.added).toBe(2);
    expect(plan.kept).toBe(1);
  });

  it("avoids duplicate node IDs and self-referencing provenance in combined merges", () => {
    const colliding = computeMergePlan(
      main,
      [node("m1", "same id edit")],
      "merge-commits",
    );
    expect(colliding.nodes.map((n) => n.id)).toEqual(["m1", "m2"]);
    expect(colliding.nodes.find((n) => n.id === "m1")?.question_text).toBe("same id edit");
    expect(colliding.updated).toBe(1);
    expect(colliding.added).toBe(0);

    const selfProv = computeMergePlan(
      main,
      [node("x1", "edited", "m1")],
      "merge-commits",
    );
    expect(selfProv.nodes.find((n) => n.id === "m1")?.forked_from_node_id).toBeUndefined();
  });
});
