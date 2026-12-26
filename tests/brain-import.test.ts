import { describe, expect, it } from "vitest";
import {
  assertImportFileSize,
  validateBrainImport,
  MAX_IMPORT_FILE_BYTES,
} from "../lib/brain-import";

const goodBrain = {
  id: "b1",
  title: "My Brain",
  category: "general",
  description: "",
  created_at: 1,
  root_node_id: "n1",
};
const goodNode = { id: "n1", brain_id: "b1", node_type: "question", question_text: "q" };

describe("brain import validation", () => {
  it("accepts a well-formed portable file", () => {
    const result = validateBrainImport({ brains: [goodBrain], nodes: [goodNode] });
    expect(result.brains).toHaveLength(1);
    expect(result.nodes).toHaveLength(1);
  });

  it("rejects truthy-but-wrong shapes that the old check accepted", () => {
    expect(() => validateBrainImport({ brains: "hello", nodes: 5 })).toThrow("arrays");
    expect(() => validateBrainImport({ brains: [5], nodes: [] })).toThrow("not an object");
    expect(() => validateBrainImport({ brains: [{ id: "b" }], nodes: [] })).toThrow("no title");
    expect(() => validateBrainImport({ brains: [], nodes: [{ id: 1 }] })).toThrow("no id");
    expect(() => validateBrainImport({ brains: [], nodes: [{ id: "n", brain_id: 2 }] })).toThrow(
      "not attached",
    );
    expect(() => validateBrainImport(null)).toThrow("JSON object");
  });

  it("rejects oversized files and payloads", () => {
    expect(() => assertImportFileSize(MAX_IMPORT_FILE_BYTES + 1)).toThrow("too large");
    expect(() => assertImportFileSize(1024)).not.toThrow();
    expect(() =>
      validateBrainImport({
        brains: Array.from({ length: 501 }, (_, i) => ({ ...goodBrain, id: `b${i}` })),
        nodes: [],
      }),
    ).toThrow("Too many Brains");
  });

  it("keeps node/brain pointers as strings only", () => {
    expect(() =>
      validateBrainImport({ brains: [{ ...goodBrain, root_node_id: 42 }], nodes: [] }),
    ).toThrow("root node pointer");
  });

  it("rejects duplicate identities and nodes outside the declared Brain graph", () => {
    expect(() => validateBrainImport({
      brains: [{ ...goodBrain, id: "b1" }, { ...goodBrain, id: "b1", title: "duplicate" }],
      nodes: [goodNode],
    })).toThrow(/appears more than once/);
    expect(() => validateBrainImport({
      brains: [goodBrain],
      nodes: [goodNode, { ...goodNode, id: "n1", node_type: "outcome" }],
    })).toThrow(/appears more than once/);
    expect(() => validateBrainImport({
      brains: [goodBrain],
      nodes: [{ ...goodNode, brain_id: "missing" }],
    })).toThrow(/missing Brain/);
  });

  it("rejects broken root and edge pointers before anything can be saved", () => {
    expect(() => validateBrainImport({
      brains: [{ ...goodBrain, root_node_id: "missing" }],
      nodes: [goodNode],
    })).toThrow(/root pointer/);
    expect(() => validateBrainImport({
      brains: [goodBrain],
      nodes: [{ ...goodNode, if_true_node_id: "missing" }],
    })).toThrow(/edge pointer/);
  });

  it("accepts a self-contained multi-Brain graph", () => {
    const secondBrain = { ...goodBrain, id: "b2", title: "Second", root_node_id: "n2" };
    const secondNode = { ...goodNode, id: "n2", brain_id: "b2" };
    expect(() => validateBrainImport({
      brains: [goodBrain, secondBrain],
      nodes: [goodNode, secondNode],
    })).not.toThrow();
  });
});
