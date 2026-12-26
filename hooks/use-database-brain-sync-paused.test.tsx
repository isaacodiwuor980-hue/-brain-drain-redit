/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainData } from "../lib/types";

const m = vi.hoisted(() => ({
  getAllStrict: vi.fn(),
  getStrict: vi.fn(async () => undefined),
  save: vi.fn(),
  saveBatch: vi.fn(),
  saveCloud: vi.fn(),
  toast: vi.fn(),
  user: null as null | { id: string; uid: string; displayName: string; username: string; email: null; photoURL: null },
}));
vi.mock("@/lib/db", () => ({ idb: { getAllStrict: m.getAllStrict, getStrict: m.getStrict, saveBrainWithNodes: m.save, saveBrainDataBatch: m.saveBatch } }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/lib/auth-token", () => ({
  getAuthSession: vi.fn(async () => ({
    uid: m.user?.uid ?? "",
    token: "account-bound-test-token",
  })),
}));
vi.mock("@/lib/api/brains", () => ({ listBrains: vi.fn().mockResolvedValue({ brains: [] }), saveBrain: m.saveCloud, isBrainsError: () => false }));
vi.mock("@/lib/brain-merge", () => ({ mergeCloudWithLocal: (_cloud: unknown[], local: unknown[]) => local }));
vi.mock("@/lib/load-brain-data", () => ({ loadBrainData: vi.fn() }));
vi.mock("@/lib/delete-brain", () => ({ deleteBrainData: vi.fn() }));
vi.mock("@/lib/brain-local-export", () => ({ collectLocalBrainExport: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));
import { useDatabase } from "./use-database";

let api: ReturnType<typeof useDatabase>;
let client: QueryClient;
let root: ReturnType<typeof createRoot>;
let el: HTMLDivElement;
function Probe() {
  const value = useDatabase();
  useEffect(() => { api = value; });
  return null;
}
const data = {
  brain: { id: "synthetic", title: "example", category: "test", description: "", created_at: 1, root_node_id: null },
  nodes: [],
} as BrainData;
const ownedBrain = { ...data.brain, localOwnerId: "test-user" };

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  m.user = { id: "test-user", uid: "test-user", displayName: "Test", username: "test", email: null, photoURL: null };
  m.getAllStrict.mockResolvedValue([ownedBrain]);
  m.save.mockResolvedValue(undefined);
  m.saveBatch.mockResolvedValue(undefined);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  el.remove();
});

describe("account-scoped Brain local save containment", () => {
  it("keeps edits on this device under the verified local account owner", async () => {
    await act(async () => { await api.saveBrainData(data); });
    expect(m.save).toHaveBeenCalledWith(ownedBrain, data.nodes, "test-user", expect.any(Function));
    expect(m.saveCloud).not.toHaveBeenCalled();
    expect(m.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Saved on this device" }));
  });

  it("keeps an empty batch as a no-op", async () => {
    await act(async () => { await api.saveBrainDataBatch([]); });
    expect(m.saveBatch).not.toHaveBeenCalled();
    expect(m.saveCloud).not.toHaveBeenCalled();
    expect(m.toast).not.toHaveBeenCalled();
  });

  it("uses one batch transaction for multi-Brain imports", async () => {
    const second = { ...data, brain: { ...data.brain, id: "second" } };
    await act(async () => { await api.saveBrainDataBatch([data, second]); });
    const ownedData = [data, second].map((item) => ({
      ...item,
      brain: { ...item.brain, localOwnerId: "test-user" },
    }));
    expect(m.saveBatch).toHaveBeenCalledWith(ownedData, "test-user", expect.any(Function));
    expect(m.save).not.toHaveBeenCalled();
    expect(m.saveCloud).not.toHaveBeenCalled();
  });

  it("fails before cloud sending if local storage fails", async () => {
    m.save.mockRejectedValueOnce(new Error("quota"));
    await act(async () => {
      await expect(api.saveBrainData(data)).rejects.toThrow("quota");
    });
    expect(m.saveCloud).not.toHaveBeenCalled();
  });

  it("hides the previous account's Brain results immediately during account switching", async () => {
    const bobBrain = { ...data.brain, id: "bob-brain", localOwnerId: "bob" };
    m.getAllStrict.mockImplementation(async () => {
      if (m.user?.uid === "bob") {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return [bobBrain];
      }
      return [ownedBrain];
    });

    expect(api.brains).toEqual([ownedBrain]);
    await act(async () => {
      m.user = { id: "bob", uid: "bob", displayName: "Bob", username: "bob", email: null, photoURL: null };
      root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
    });

    // No stale Alice data may be used as placeholder data for the Bob query.
    expect(api.brains).toEqual([]);
    for (let attempt = 0; attempt < 30 && api.brains.length === 0; attempt += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }
    expect(api.brains).toEqual([bobBrain]);
  });

  it("does not read local Brains without an active account", async () => {
    m.getAllStrict.mockClear();
    m.user = null;
    await act(async () => {
      root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(api.brains).toEqual([]);
    expect(m.getAllStrict).not.toHaveBeenCalled();
  });
});
