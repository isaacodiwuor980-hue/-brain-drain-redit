import { describe, expect, it } from "vitest";
import type { Brain, Branch, Node } from "./types";
import { assertLocalBrainBranchSnapshotAccess } from "./brain-branch-snapshot";

const ownerId = "owner-1";
const brain: Brain = {
  id: "brain-1",
  localOwnerId: ownerId,
  title: "Local Brain",
  category: "",
  description: "",
  created_at: 1,
  root_node_id: "root",
};
const main: Branch = {
  id: "main-id",
  brain_id: brain.id,
  name: "main",
  isMain: true,
  created_at: 1,
};
const feature: Branch = {
  id: "feature-id",
  brain_id: brain.id,
  name: "feature/analysis",
  isMain: false,
  created_at: 2,
};
const makeNode = (id: string, branchId?: string, localOwnerId = ownerId): Node => ({
  id,
  brain_id: brain.id,
  localOwnerId,
  branch_id: branchId,
  node_type: "question",
  question_text: id,
});

describe("local Brain runtime snapshot authorization", () => {
  it("accepts a snapshot whose Brain, branch, owner, nodes and root all match", () => {
    expect(() => assertLocalBrainBranchSnapshotAccess(
      { brainId: brain.id, branchId: feature.id, nodes: [makeNode("root", feature.id)], rootNodeId: "root" },
      ownerId,
      brain,
      feature,
    )).not.toThrow();
  });

  it("rejects an in-memory snapshot after the active account changes", () => {
    expect(() => assertLocalBrainBranchSnapshotAccess(
      { brainId: brain.id, branchId: feature.id, nodes: [makeNode("root", feature.id)], rootNodeId: "root" },
      "different-owner",
      brain,
      feature,
    )).toThrow(/not owned by the active account/i);
  });

  it("rejects nodes from another branch or another local owner", () => {
    expect(() => assertLocalBrainBranchSnapshotAccess(
      { brainId: brain.id, branchId: feature.id, nodes: [makeNode("root", main.id)], rootNodeId: "root" },
      ownerId,
      brain,
      feature,
    )).toThrow(/outside the authorized branch/i);
    expect(() => assertLocalBrainBranchSnapshotAccess(
      { brainId: brain.id, branchId: feature.id, nodes: [makeNode("root", feature.id, "other-owner")], rootNodeId: "root" },
      ownerId,
      brain,
      feature,
    )).toThrow(/outside the authorized branch/i);
  });

  it("allows legacy untagged nodes on the default branch but rejects them on a feature branch", () => {
    expect(() => assertLocalBrainBranchSnapshotAccess(
      { brainId: brain.id, branchId: main.id, nodes: [makeNode("root")], rootNodeId: "root" },
      ownerId,
      brain,
      main,
    )).not.toThrow();
    expect(() => assertLocalBrainBranchSnapshotAccess(
      { brainId: brain.id, branchId: feature.id, nodes: [makeNode("root")], rootNodeId: "root" },
      ownerId,
      brain,
      feature,
    )).toThrow(/outside the authorized branch/i);
  });

  it("rejects a deleted or mismatched branch, cloud-only Brain and invalid root", () => {
    const snapshot = { brainId: brain.id, branchId: feature.id, nodes: [makeNode("root", feature.id)], rootNodeId: "root" };
    expect(() => assertLocalBrainBranchSnapshotAccess(snapshot, ownerId, brain, { ...feature, id: "deleted" }))
      .toThrow(/no longer available/i);
    expect(() => assertLocalBrainBranchSnapshotAccess(snapshot, ownerId, { ...brain, __cloudMetadataOnly: true }, feature))
      .toThrow(/not owned/i);
    expect(() => assertLocalBrainBranchSnapshotAccess({ ...snapshot, rootNodeId: "missing" }, ownerId, brain, feature))
      .toThrow(/root is outside/i);
  });
});
