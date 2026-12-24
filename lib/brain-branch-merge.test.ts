import { describe, expect, it } from "vitest";

import {
  compareBranchWithMain,
  mergeBranchSnapshots,
  nodeFingerprint,
  type MergeNode,
} from "./brain-branch-merge";

/**
 * The merge is the part of branching that can silently lose work, so the tests
 * are written as the failure modes: a clean fast-forward, an addition, a node
 * both sides edited, a fork with no baseline, a broken edge, and a root that is
 * not in the result. Every conflict must leave nothing to write.
 */

const mainQuestion = (over: Partial<MergeNode> & { id: string }): MergeNode => ({
  node_type: "question",
  question_text: "Is the patient stable?",
  if_true_node_id: null,
  if_false_node_id: null,
  ...over,
});

const mainOutcome = (over: Partial<MergeNode> & { id: string }): MergeNode => ({
  node_type: "outcome",
  result_text: "Escalate now",
  ...over,
});

/** A fork of two nodes: question + outcome. */
const fork = () => {
  const mainNodes = [
    mainQuestion({ id: "m-q", if_true_node_id: "m-o", if_false_node_id: null }),
    mainOutcome({ id: "m-o" }),
  ];
  const branchNodes = [
    mainQuestion({
      id: "f-q",
      forked_from_node_id: "m-q",
      if_true_node_id: "f-o",
      if_false_node_id: null,
    }),
    mainOutcome({ id: "f-o", forked_from_node_id: "m-o" }),
  ];
  const baseline = {
    "f-q": nodeFingerprint(mainNodes[0]),
    "f-o": nodeFingerprint(mainNodes[1]),
  };
  return { mainNodes, branchNodes, baseline, mainRootId: "m-q", branchRootId: "f-q" };
};

describe("branch merge", () => {
  it("fast-forwards an untouched branch without inventing changes", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.summary).toMatchObject({ added: 0, updated: 0, unchanged: 2 });
    expect(plan.rootNodeId).toBe("m-q");
    expect(plan.nodes).toHaveLength(2);
  });

  it("applies a branch edit to the target node, keeping the target id", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes[0] = { ...branchNodes[0], question_text: "Is the airway open?" };

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
    });

    expect(plan.conflicts).toEqual([]);
    const mergedQuestion = plan.nodes.find((node) => node.id === "m-q");
    expect(mergedQuestion?.question_text).toBe("Is the airway open?");
    expect(plan.summary.updated).toBe(1);
  });

  it("adds nodes the branch created and keeps nodes main gained after the fork", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes.push(mainOutcome({ id: "f-new", forked_from_node_id: undefined }));
    mainNodes.push(mainOutcome({ id: "m-added-later" }));

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.nodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(["m-q", "m-o", "f-new", "m-added-later"]),
    );
    expect(plan.summary).toMatchObject({ added: 1, keptFromMain: 1 });
    expect(plan.nodes.find((node) => node.id === "f-new")?.forked_from_node_id).toBeUndefined();
  });

  it("can give added nodes fresh ids and rewire their edges", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes.push(mainOutcome({ id: "f-new" }));
    branchNodes[1] = { ...branchNodes[1], if_true_node_id: null };

    let issued = 0;
    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
      idFactory: () => `new-${++issued}`,
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.nodes.some((node) => node.id === "new-1")).toBe(true);
    expect(plan.nodes.some((node) => node.id === "f-new")).toBe(false);
    expect(plan.nodes.some((node) => node.id === "m-o")).toBe(true);
  });

  it("refuses to merge a node both sides changed", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes[1] = { ...branchNodes[1], result_text: "Call the registrar" };
    mainNodes[1] = { ...mainNodes[1], result_text: "Call the consultant" };

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
    });

    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]).toMatchObject({ kind: "both_changed", nodeId: "f-o" });
    expect(plan.nodes).toEqual([]);
    expect(plan.rootNodeId).toBeNull();
  });

  it("treats a branch diff with no baseline as a review item, not an overwrite", () => {
    const { mainNodes, branchNodes, mainRootId, branchRootId } = fork();
    branchNodes[0] = { ...branchNodes[0], question_text: "Changed on the branch" };

    const plan = mergeBranchSnapshots({ mainNodes, branchNodes, mainRootId, branchRootId });

    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0].detail).toMatch(/before merge baselines were recorded/u);
    expect(plan.nodes).toEqual([]);
  });

  it("keeps the main version when only main changed", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    mainNodes[0] = { ...mainNodes[0], question_text: "Is the airway open?" };

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.nodes.find((node) => node.id === "m-q")?.question_text).toBe("Is the airway open?");
    expect(plan.summary.updated).toBe(0);
  });

  it("remaps edges through the lineage so the merged graph stays connected", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes[0] = { ...branchNodes[0], if_true_node_id: "f-o" };

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
    });

    expect(plan.conflicts).toEqual([]);
    const mergedQuestion = plan.nodes.find((node) => node.id === "m-q");
    expect(mergedQuestion?.if_true_node_id).toBe("m-o");
  });

  it("reports a dangling edge instead of writing a broken graph", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes[0] = { ...branchNodes[0], if_false_node_id: "missing-node" };

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
    });

    expect(plan.conflicts.some((conflict) => conflict.kind === "dangling_edge")).toBe(true);
    expect(plan.nodes).toEqual([]);
  });

  it("reports a root that is not part of the merged result", () => {
    const { mainNodes, branchNodes, baseline, mainRootId } = fork();
    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId: "root-that-does-not-exist",
    });

    expect(plan.conflicts.some((conflict) => conflict.kind === "missing_root")).toBe(true);
    expect(plan.rootNodeId).toBeNull();
  });

  it("reports an id collision for a branch node that reuses a target id", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes.push(mainOutcome({ id: "m-o" }));

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
    });

    expect(plan.conflicts.some((conflict) => conflict.kind === "id_collision")).toBe(true);
    expect(plan.nodes).toEqual([]);
  });
});

describe("branch compare", () => {
  it("counts additions and edits without claiming deletions", () => {
    const { mainNodes, branchNodes } = fork();
    branchNodes[1] = { ...branchNodes[1], result_text: "Call the registrar" };
    branchNodes.push(mainOutcome({ id: "f-new" }));
    mainNodes.push(mainOutcome({ id: "m-added-later" }));

    const diff = compareBranchWithMain(mainNodes, branchNodes);

    expect(diff.added).toEqual(["f-new"]);
    expect(diff.changed).toEqual(["f-o"]);
    expect(diff.onlyOnTarget).toEqual(["m-added-later"]);
  });
});

describe("snapshot merge strategies", () => {
  it("rejects an unknown strategy instead of silently using another merge behavior", () => {
    const input = fork();
    expect(() => mergeBranchSnapshots({
      ...input,
      strategy: "delete-everything" as "squash",
    })).toThrow("Unknown local Brain branch merge strategy");
  });

  it("squash drops target-only nodes and rewires branch additions without bypassing lineage", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    mainNodes.push(mainOutcome({ id: "m-later" }));
    branchNodes.push(mainOutcome({ id: "f-new" }));
    branchNodes[0] = { ...branchNodes[0], if_true_node_id: "f-new" };
    let issued = 0;

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
      strategy: "squash",
      idFactory: () => `new-${++issued}`,
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.nodes.map((node) => node.id).sort()).toEqual(["m-o", "m-q", "new-1"]);
    expect(plan.nodes.find((node) => node.id === "m-q")?.if_true_node_id).toBe("new-1");
    expect(plan.rootNodeId).toBe("m-q");
    expect(plan.summary).toMatchObject({ added: 1, updated: 1, keptFromMain: 1 });
  });

  it("reports a fresh-id collision instead of overwriting a target node", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes.push(mainOutcome({ id: "f-new" }));

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
      idFactory: () => "m-o",
    });

    expect(plan.conflicts.some((conflict) => conflict.kind === "id_collision")).toBe(true);
    expect(plan.nodes).toEqual([]);
  });

  it("squash refuses dual edits instead of overwriting either side", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes[1] = { ...branchNodes[1], result_text: "Branch version" };
    mainNodes[1] = { ...mainNodes[1], result_text: "Main version" };

    const plan = mergeBranchSnapshots({
      mainNodes,
      branchNodes,
      baseline,
      mainRootId,
      branchRootId,
      strategy: "squash",
    });

    expect(plan.conflicts.some((conflict) => conflict.kind === "both_changed")).toBe(true);
    expect(plan.nodes).toEqual([]);
    expect(plan.rootNodeId).toBeNull();
  });

  it("rebase uses the same combined three-way content as merge-commits", () => {
    const { mainNodes, branchNodes, baseline, mainRootId, branchRootId } = fork();
    branchNodes[0] = { ...branchNodes[0], question_text: "Branch edit" };
    const input = { mainNodes, branchNodes, baseline, mainRootId, branchRootId };

    const combined = mergeBranchSnapshots(input);
    const rebased = mergeBranchSnapshots({ ...input, strategy: "rebase" });

    expect(rebased.nodes).toEqual(combined.nodes);
    expect(rebased.rootNodeId).toBe(combined.rootNodeId);
  });
});
