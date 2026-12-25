import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { idb, resetDBConnection } from "./db";
import type { Brain, Node } from "./types";

const owner = "local-user-a";
const mocks = vi.hoisted(() => ({ getBrain: vi.fn(), getAuthSession: vi.fn(), apiEnabled: true }));
vi.mock("./env", () => ({ env: { get apiEnabled() { return mocks.apiEnabled; } } }));
vi.mock("./auth-token", () => ({ getAuthSession: mocks.getAuthSession }));
vi.mock("./api/brains", () => ({ getBrain: mocks.getBrain }));
import { loadBrainData } from "./load-brain-data";

const remoteBrain: Brain & { isPublic: boolean; authorId?: string } = {
  id: "b1", title: "Remote", category: "", description: "", created_at: 1, root_node_id: "n1",
  isPublic: true, authorId: "cloud-owner",
};
const localBrain: Brain = { ...remoteBrain, localOwnerId: owner, title: "Local edit" };
const node: Node = { id: "n1", brain_id: "b1", node_type: "outcome", result_text: "Done" };
const ownedNode: Node = { ...node, localOwnerId: owner };

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  mocks.apiEnabled = true;
  mocks.getAuthSession.mockReset().mockResolvedValue({ uid: owner, token: "token" });
  mocks.getBrain.mockReset().mockResolvedValue({ brain: remoteBrain, nodes: [node], source: "supabase" });
});
afterEach(() => { resetDBConnection(); vi.unstubAllGlobals(); });

describe("owner-checked Brain detail loading", () => {
  it("loads a public cloud detail without copying it into the editable local store", async () => {
    await idb.cacheNewBrains([remoteBrain]);
    const result = await loadBrainData("b1", owner);
    expect(mocks.getBrain).toHaveBeenCalledWith("b1", undefined, "token");
    expect(result?.brain).toMatchObject({ id: "b1", __cloudMetadataOnly: true });
    expect(result?.brain.localOwnerId).toBeUndefined();
    expect(result?.nodes[0].localOwnerId).toBeUndefined();
    expect(await idb.get("brains", "b1")).toMatchObject({ __cloudMetadataOnly: true });
    expect(await idb.getAllByIndex("nodes", "brain_id", "b1")).toEqual([]);
  });

  it("prefers a verified local edit created while the cloud request is pending", async () => {
    let resolve!: (value: unknown) => void;
    mocks.getBrain.mockReturnValue(new Promise((done) => { resolve = done; }));
    const pending = loadBrainData("b1", owner);
    await vi.waitFor(() => expect(mocks.getBrain).toHaveBeenCalled());
    const localNode = { ...node, result_text: "Local result" };
    await idb.saveBrainWithNodes(localBrain, [{ ...localNode, localOwnerId: owner }], owner);
    resolve({ brain: remoteBrain, nodes: [node] });
    expect(await pending).toEqual({ brain: localBrain, nodes: [{ ...localNode, localOwnerId: owner }] });
  });

  it("does not read another account's or an unowned local record", async () => {
    await idb.putStrict("brains", { ...localBrain, localOwnerId: "local-user-b", title: "Other account secret" });
    mocks.getBrain.mockRejectedValue(new Error("offline"));
    await expect(loadBrainData("b1", owner)).rejects.toThrow(/another or unverified/i);
    expect(mocks.getBrain).not.toHaveBeenCalled();
    expect(await idb.get("brains", "b1")).toMatchObject({ title: "Other account secret", localOwnerId: "local-user-b" });
  });

  it("keeps cloud metadata unchanged when the network fails", async () => {
    await idb.cacheNewBrains([remoteBrain]);
    mocks.getBrain.mockRejectedValue(new Error("offline"));
    await expect(loadBrainData("b1", owner)).rejects.toThrow("offline");
    expect(await idb.get("brains", "b1")).toMatchObject({ __cloudMetadataOnly: true });
    expect(await idb.getAllByIndex("nodes", "brain_id", "b1")).toEqual([]);
  });

  it("refuses a cloud token captured from a different Supabase Auth account", async () => {
    mocks.getAuthSession.mockResolvedValue({ uid: "supabase-user-b", token: "token-b" });
    await expect(loadBrainData("b1", owner)).rejects.toThrow(/sign-in changed/i);
    expect(mocks.getBrain).not.toHaveBeenCalled();
  });

  it("does not use an unowned legacy local record as account ownership proof", async () => {
    await idb.putStrict("brains", { ...remoteBrain, title: "Legacy unowned secret" });
    mocks.getBrain.mockRejectedValue(new Error("offline"));
    await expect(loadBrainData("b1", owner)).rejects.toThrow(/another or unverified/i);
    expect(mocks.getBrain).not.toHaveBeenCalled();
    expect(await idb.get("brains", "b1")).toMatchObject({ title: "Legacy unowned secret" });
  });

  it("rejects foreign or unowned nodes claiming a local Brain instead of returning a partial list", async () => {
    await idb.putStrict("brains", localBrain);
    await idb.putStrict("nodes", ownedNode);
    await idb.putStrict("nodes", { ...node, id: "foreign-node", localOwnerId: "local-user-b" });
    await idb.putStrict("nodes", { ...node, id: "legacy-node", localOwnerId: undefined });
    await expect(loadBrainData("b1", owner)).rejects.toThrow(/nodes/i);
    expect(mocks.getBrain).not.toHaveBeenCalled();
  });

  it("returns an owned local brain without a cloud request", async () => {
    await idb.saveBrainWithNodes(localBrain, [ownedNode], owner);
    expect(await loadBrainData("b1", owner)).toEqual({ brain: localBrain, nodes: [ownedNode] });
    expect(mocks.getBrain).not.toHaveBeenCalled();
  });

  it("strips forged ownership from a cloud response and rejects malformed rows", async () => {
    mocks.getBrain.mockResolvedValue({
      brain: { ...remoteBrain, localOwnerId: owner },
      nodes: [{ ...node, localOwnerId: owner }],
      source: "supabase",
    });
    const result = await loadBrainData("b1", owner);
    expect(result?.brain.localOwnerId).toBeUndefined();
    expect(result?.brain).toMatchObject({ __cloudMetadataOnly: true });
    expect(result?.nodes[0].localOwnerId).toBeUndefined();

    mocks.getBrain.mockResolvedValue({ brain: remoteBrain, nodes: [{ ...node, brain_id: "other" }], source: "supabase" });
    await expect(loadBrainData("b1", owner)).rejects.toThrow(/malformed/i);
  });

  it("rejects foreign-private cloud detail but allows an exact owner match", async () => {
    mocks.getBrain.mockResolvedValue({
      brain: { ...remoteBrain, isPublic: false, authorId: "local-user-b" },
      nodes: [node], source: "supabase",
    });
    await expect(loadBrainData("b1", owner)).rejects.toThrow(/not visible/i);

    mocks.getBrain.mockResolvedValue({
      brain: { ...remoteBrain, isPublic: false, authorId: owner },
      nodes: [node], source: "supabase",
    });
    const result = await loadBrainData("b1", owner);
    expect(result?.brain).toMatchObject({ isPublic: false, authorId: owner, __cloudMetadataOnly: true });
    expect(result?.brain.localOwnerId).toBeUndefined();
  });

  it("does not return cloud data without verified server provenance", async () => {
    mocks.getBrain.mockResolvedValue({ brain: remoteBrain, nodes: [node], source: "degraded" });
    await expect(loadBrainData("b1", owner)).resolves.toBeNull();
  });

  it("requires an active account owner", async () => {
    await expect(loadBrainData("b1", "")).rejects.toThrow(/sign in or continue as a guest/i);
    expect(mocks.getBrain).not.toHaveBeenCalled();
  });
});
