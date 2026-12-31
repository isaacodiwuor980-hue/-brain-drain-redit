import "fake-indexeddb/auto";
import { expect, test } from "vitest";
import { idb } from "./db";
import { saveBrainGuarded } from "./brain-freeze";
import { validateBrainImport } from "./brain-import";

const node = { id: "n", brain_id: "b", node_type: "question" as const, question_text: "original" };

test("a frozen Brain cannot be edited through a branch save", async () => {
  await saveBrainGuarded({ id: "b", title: "T", localOwnerId: "u", root_node_id: "n", releaseImmutability: true } as never, [node], "u");
  await idb.ensureLocalBrainDefaultBranch("b", "u", { id: "m", brain_id: "b", name: "main", isMain: true, root_node_id: "n", created_at: 1 });
  await expect(
    idb.saveLocalBrainBranchSnapshot("b", "m", "u", [{ ...node, question_text: "changed" }], "n"),
  ).rejects.toThrow(/frozen/);
});

test("import rejects an unknown node type", () => {
  expect(() => validateBrainImport({ brains: [{ id: "c", title: "C" }], nodes: [{ id: "x", brain_id: "c", node_type: "banana" }] })).toThrow(/unknown type/);
});
