import { describe, expect, it } from "vitest";
import type { Brain, Node } from "./types";
import { preparePortableBrainShare } from "./prepare-brain-share";
import { decodeShareHash } from "./share-link";

const owner = "00000000-0000-4000-8000-000000000001";
const brain: Brain = {
  id: "brain-1",
  localOwnerId: owner,
  cloudRevision: 7,
  title: "Systems map",
  category: "engineering",
  description: "A local reasoning tree",
  created_at: 1,
  root_node_id: "node-1",
  repo_status: "public_repo",
};
const nodes: Node[] = [{
  id: "node-1",
  brain_id: "brain-1",
  localOwnerId: owner,
  node_type: "question",
  question_text: "What should happen?",
  attachments: [],
  branch_id: "local-feature-branch",
  forked_from_node_id: "source-node",
}];

describe("portable Brain sharing", () => {
  it("builds a portable link without account identifiers, cloud cursors or local visibility markers", () => {
    const url = preparePortableBrainShare(brain, nodes, owner, "https://mindspool.example", "/library");
    expect(url.startsWith("https://mindspool.example/#share=")).toBe(true);
    const decoded = decodeShareHash(new URL(url).hash);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.payload.brain).not.toHaveProperty("localOwnerId");
    expect(decoded.payload.brain).not.toHaveProperty("cloudRevision");
    expect(decoded.payload.brain.repo_status).toBe("private");
    expect(decoded.payload.nodes[0]).not.toHaveProperty("localOwnerId");
    expect(decoded.payload.nodes[0]).not.toHaveProperty("branch_id");
    expect(decoded.payload.nodes[0]).not.toHaveProperty("forked_from_node_id");
    expect(decoded.payload.nodes[0].brain_id).toBe("brain-1");
  });

  it("rejects missing or mismatched owner identity", () => {
    expect(() => preparePortableBrainShare(brain, nodes, null, "https://mindspool.example", "/"))
      .toThrow(/verified owner/);
    expect(() => preparePortableBrainShare(brain, nodes, "another-user", "https://mindspool.example", "/"))
      .toThrow(/verified owner/);
    expect(() => preparePortableBrainShare(brain, nodes.map(node => ({ ...node, localOwnerId: "another-user" })), owner, "https://mindspool.example", "/"))
      .toThrow(/not owned/);
  });

  it("rejects private attachments and nodes attached to a different Brain", () => {
    expect(() => preparePortableBrainShare(brain, [{ ...nodes[0], attachments: [{ id: "private-file" } as never] }], owner, "https://mindspool.example", "/"))
      .toThrow(/private file attachments/);
    expect(() => preparePortableBrainShare(brain, [{ ...nodes[0], brain_id: "other-brain" }], owner, "https://mindspool.example", "/"))
      .toThrow(/not owned/);
  });
});
