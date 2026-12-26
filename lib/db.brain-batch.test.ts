import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import { brainContentFingerprint, FROZEN_MESSAGE, saveBrainGuarded, saveBrainGuardedBatch } from "./brain-freeze";
import type { Brain, Node } from "./types";

const owner = "local-user-a";
const other = "local-user-b";
const makeBrain = (id: string, localOwnerId = owner): Brain => ({
  id,
  localOwnerId,
  title: id,
  category: "",
  description: "",
  created_at: 1,
  root_node_id: null,
});
const makeNode = (id: string, brain_id: string, localOwnerId = owner): Node => ({
  id,
  brain_id,
  localOwnerId,
  node_type: "question",
  question_text: id,
});

afterEach(() => {
  resetDBConnection();
  vi.unstubAllGlobals();
});

describe("atomic Brain import batches", () => {
  it("commits every Brain and node in one transaction", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainDataBatch([
      { brain: makeBrain("b1"), nodes: [makeNode("n1", "b1")] },
      { brain: makeBrain("b2"), nodes: [makeNode("n2", "b2")] },
    ], owner);

    expect(await idb.get("brains", "b1")).toMatchObject({ id: "b1", localOwnerId: owner });
    expect(await idb.get("brains", "b2")).toMatchObject({ id: "b2", localOwnerId: owner });
    expect(await idb.get("nodes", "n1")).toMatchObject({ brain_id: "b1", localOwnerId: owner });
    expect(await idb.get("nodes", "n2")).toMatchObject({ brain_id: "b2", localOwnerId: owner });
  });

  it("treats an empty batch as a no-op", async () => {
    await expect(idb.saveBrainDataBatch([], owner)).resolves.toBeUndefined();
  });

  it("attaches the verified owner to portable import rows", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const { localOwnerId: _brainOwner, ...portableBrain } = makeBrain("portable");
    const { localOwnerId: _nodeOwner, ...portableNode } = makeNode("portable-node", "portable");
    await saveBrainGuardedBatch([{ brain: portableBrain, nodes: [portableNode] }], owner);

    expect(await idb.get("brains", "portable")).toMatchObject({ localOwnerId: owner });
    expect(await idb.get("nodes", "portable-node")).toMatchObject({ localOwnerId: owner });
  });

  it("uses a stable snapshot while the database opens", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const brain = makeBrain("snapshot");
    const node = makeNode("snapshot-node", "snapshot");
    const data = [{ brain, nodes: [node] }];
    const saving = idb.saveBrainDataBatch(data, owner);

    brain.title = "mutated after save started";
    node.id = "mutated-node";
    node.brain_id = "other-brain";
    await saving;

    expect(await idb.get("brains", "snapshot")).toMatchObject({ title: "snapshot" });
    expect(await idb.get("nodes", "snapshot-node")).toMatchObject({ brain_id: "snapshot" });
    expect(await idb.get("nodes", "mutated-node")).toBeUndefined();
  });

  it("keeps nested mutable fields stable while the database opens", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const brain = {
      ...makeBrain("nested-snapshot"),
      tags: ["original"],
      source_refs: [{ type: "url" as const, id: "https://example.com", label: "original" }],
    };
    const node = {
      ...makeNode("nested-node", "nested-snapshot"),
      attachments: [{ type: "html" as const, name: "original", data: "<p>original</p>", size: 1 }],
      position: { nested: { value: 1 } },
    };
    const saving = idb.saveBrainDataBatch([{ brain, nodes: [node] }], owner);

    brain.tags.push("mutated");
    brain.source_refs[0].label = "mutated";
    node.attachments[0].name = "mutated";
    node.position.nested.value = 2;
    await saving;

    expect(await idb.get<Brain>("brains", "nested-snapshot")).toMatchObject({
      tags: ["original"],
      source_refs: [{ label: "original" }],
    });
    expect(await idb.get<Node>("nodes", "nested-node")).toMatchObject({
      attachments: [{ name: "original" }],
      position: { nested: { value: 1 } },
    });
  });

  it("uses the detached snapshot for guarded freeze checks", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const originalBrain = {
      ...makeBrain("guarded-nested"),
      tags: ["original"],
      releaseImmutability: true,
    };
    const originalNodes = [{
      ...makeNode("guarded-node", "guarded-nested"),
      position: { nested: { value: 1 } },
    }];
    const frozen = {
      ...originalBrain,
      releasedFingerprint: brainContentFingerprint(originalBrain, originalNodes),
    };
    await idb.saveBrainWithNodes(frozen, originalNodes, owner);

    const incoming = { ...frozen, tags: ["original"] };
    const incomingNodes = [{
      ...originalNodes[0],
      position: { nested: { value: 1 } },
    }];
    const saving = saveBrainGuarded(incoming, incomingNodes, owner);
    incoming.tags.push("mutated");
    incomingNodes[0].question_text = "mutated later";
    incomingNodes[0].position.nested.value = 2;
    await saving;

    expect(await idb.get<Brain>("brains", "guarded-nested")).toMatchObject({
      title: "guarded-nested",
      tags: ["original"],
    });
    expect(await idb.get<Node>("nodes", "guarded-node")).toMatchObject({
      question_text: "guarded-node",
      position: { nested: { value: 1 } },
    });
  });

  it("rolls back earlier writes when a later node cannot be stored", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const invalid = { ...makeNode("bad", "b2"), cannotClone: () => {} } as unknown as Node;
    await expect(idb.saveBrainDataBatch([
      { brain: makeBrain("b1"), nodes: [makeNode("n1", "b1")] },
      { brain: makeBrain("b2"), nodes: [invalid] },
    ], owner)).rejects.toThrow();

    expect(await idb.get("brains", "b1")).toBeUndefined();
    expect(await idb.get("brains", "b2")).toBeUndefined();
    expect(await idb.get("nodes", "n1")).toBeUndefined();
    expect(await idb.get("nodes", "bad")).toBeUndefined();
  });

  it("preserves existing owned and foreign rows when any batch member is foreign", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await idb.saveBrainWithNodes(makeBrain("b1"), [makeNode("n1", "b1")], owner);
    await idb.saveBrainWithNodes(makeBrain("b2", other), [makeNode("n2", "b2", other)], other);

    await expect(idb.saveBrainDataBatch([
      { brain: { ...makeBrain("b1"), title: "changed" }, nodes: [makeNode("n1", "b1")] },
      { brain: makeBrain("b2"), nodes: [makeNode("n2", "b2")] },
    ], owner)).rejects.toThrow(/another or unverified account/);

    expect(await idb.get("brains", "b1")).toMatchObject({ title: "b1" });
    expect(await idb.get("nodes", "n1")).toMatchObject({ brain_id: "b1" });
    expect(await idb.get("brains", "b2")).toMatchObject({ localOwnerId: other });
    expect(await idb.get("nodes", "n2")).toMatchObject({ localOwnerId: other });
  });

  it("rejects duplicate Brain identities before writing anything", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await expect(idb.saveBrainDataBatch([
      { brain: makeBrain("b1"), nodes: [] },
      { brain: makeBrain("b1"), nodes: [] },
    ], owner)).rejects.toThrow(/Duplicate Brain/);
    expect(await idb.get("brains", "b1")).toBeUndefined();
  });

  it("checks the current Brain when preparing a single save", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const original = { ...makeBrain("single"), title: "original" };
    const incoming = { ...original, title: "edited" };
    await idb.saveBrainWithNodes(original, [], owner);
    let seenExisting: Brain | null | undefined;
    await idb.saveBrainWithNodes(incoming, [], owner, (existing) => {
      seenExisting = existing;
      return incoming;
    });

    expect(seenExisting).toMatchObject({ title: "original" });
    expect(await idb.get("brains", "single")).toMatchObject({ title: "edited" });
  });

  it("rejects a frozen single save through the shared preparation path", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const oldBrain = { ...makeBrain("single-frozen"), title: "old", releaseImmutability: true };
    const oldNodes = [makeNode("single-frozen-node", "single-frozen")];
    const frozen = { ...oldBrain, releasedFingerprint: brainContentFingerprint(oldBrain, oldNodes) };
    await idb.saveBrainWithNodes(frozen, oldNodes, owner);

    await expect(saveBrainGuarded({ ...frozen, title: "edited" }, oldNodes, owner)).rejects.toThrow(FROZEN_MESSAGE);
    expect(await idb.get("brains", "single-frozen")).toMatchObject({ title: "old" });
    expect(await idb.get("nodes", "single-frozen-node")).toMatchObject({ question_text: "single-frozen-node" });
  });

  it("applies freeze policy before committing any member of the batch", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const oldBrain = { ...makeBrain("frozen"), title: "old", releaseImmutability: true };
    const oldNodes = [makeNode("n1", "frozen")];
    const frozen = { ...oldBrain, releasedFingerprint: brainContentFingerprint(oldBrain, oldNodes) };
    await idb.saveBrainWithNodes(frozen, oldNodes, owner);

    await expect(saveBrainGuardedBatch([
      { brain: makeBrain("new"), nodes: [] },
      { brain: { ...frozen, title: "edited" }, nodes: oldNodes },
    ], owner)).rejects.toThrow(FROZEN_MESSAGE);

    expect(await idb.get("brains", "new")).toBeUndefined();
    expect(await idb.get("brains", "frozen")).toMatchObject({ title: "old" });
    expect(await idb.get("nodes", "n1")).toMatchObject({ question_text: "n1" });
  });

  it("serializes concurrent freeze and edit saves without a stale pre-read", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const base = makeBrain("concurrent");
    const nodes = [makeNode("concurrent-node", "concurrent")];
    await idb.saveBrainWithNodes(base, nodes, owner);

    const freezing = saveBrainGuarded({ ...base, releaseImmutability: true }, nodes, owner);
    const editing = saveBrainGuarded({ ...base, title: "edited" }, nodes, owner);
    const results = await Promise.allSettled([freezing, editing]);

    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("rejected");
    const stored = await idb.get<Brain>("brains", "concurrent");
    expect(stored).toMatchObject({ title: "concurrent", releaseImmutability: true });
    expect(stored?.releasedFingerprint).toBe(brainContentFingerprint(base, nodes));
  });
});
