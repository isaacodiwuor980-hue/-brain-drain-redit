import { describe, expect, it } from "vitest";
import type { Brain, Branch, Node } from "./types";
import { createLocalBrainBranchExport } from "./brain-local-branch-export";

const owner = "owner-1";
const brain: Brain = {
  id: "brain-1",
  localOwnerId: owner,
  cloudRevision: 8,
  title: "Systems map",
  category: "engineering",
  description: "Private local Brain",
  created_at: 1,
  root_node_id: "main-root",
  repo_status: "public_repo",
};
const feature: Branch = { id: "feature-branch", brain_id: brain.id, name: "feature/analysis", isMain: false, created_at: 1 };
const main: Branch = { id: "main-branch", brain_id: brain.id, name: "main", isMain: true, created_at: 1 };

const makeNode = (id: string, branchId?: string): Node => ({
  id,
  brain_id: brain.id,
  localOwnerId: owner,
  branch_id: branchId,
  forked_from_node_id: id === "main-root" ? undefined : "source-node",
  node_type: "question",
  question_text: id,
});

describe("selected local Brain branch export", () => {
  it("exports only the supplied branch and removes device-only metadata", () => {
    const selected = makeNode("feature-root", "feature-branch");
    const exported = createLocalBrainBranchExport(brain, [selected], owner, selected.id, feature);
    expect(exported.brains).toHaveLength(1);
    expect(exported.brains[0]).toMatchObject({ id: "brain-1", root_node_id: "feature-root", repo_status: "private" });
    expect(exported.brains[0]).not.toHaveProperty("localOwnerId");
    expect(exported.brains[0]).not.toHaveProperty("cloudRevision");
    expect(exported.nodes).toHaveLength(1);
    expect(exported.nodes[0]).not.toHaveProperty("localOwnerId");
    expect(exported.nodes[0]).not.toHaveProperty("branch_id");
    expect(exported.nodes[0]).not.toHaveProperty("forked_from_node_id");
    expect(exported.notice).toContain("selected local branch");
  });

  it("rejects cross-owner nodes, duplicate nodes, and roots outside the selection", () => {
    expect(() => createLocalBrainBranchExport(
      brain, [{ ...makeNode("foreign", "feature-branch"), localOwnerId: "another-owner" }], owner, "foreign", feature,
    )).toThrow(/outside its owner or branch boundary/i);
    expect(() => createLocalBrainBranchExport(
      brain, [makeNode("same", "feature-branch"), makeNode("same", "feature-branch")], owner, "same", feature,
    )).toThrow(/duplicate/);
    expect(() => createLocalBrainBranchExport(
      brain, [makeNode("only-node", "feature-branch")], owner, "missing-root", feature,
    )).toThrow(/root/);
  });

  it("rejects nodes belonging to a sibling branch", () => {
    expect(() => createLocalBrainBranchExport(
      brain, [makeNode("sibling-node", "another-branch")], owner, "sibling-node", feature,
    )).toThrow(/outside its owner or branch boundary/i);
  });

  it("allows legacy untagged nodes only when exporting the default branch", () => {
    expect(() => createLocalBrainBranchExport(
      brain, [makeNode("legacy-main-node")], owner, "legacy-main-node", main,
    )).not.toThrow();
    expect(() => createLocalBrainBranchExport(
      brain, [makeNode("legacy-feature-node")], owner, "legacy-feature-node", feature,
    )).toThrow(/outside its owner or branch boundary/i);
  });

  it("rejects a Brain belonging to another account", () => {
    expect(() => createLocalBrainBranchExport({ ...brain, localOwnerId: "another-owner" }, [], owner, null, feature))
      .toThrow(/verified owner/);
  });
});
