/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pathway } from "../lib/types";

const state = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice" } as null | { id: string; uid: string },
  getAllStrict: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  trackEvent: vi.fn(),
}));

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("@/lib/db", () => ({ idb: {
  getAllStrict: state.getAllStrict,
  getStrict: state.getStrict,
  putStrict: state.putStrict,
} }));
vi.mock("@/lib/analytics", () => ({ trackEvent: state.trackEvent }));

import { usePathways } from "./use-pathways";

const alicePath: Pathway = {
  id: "path-alice", title: "Alice path", description: "", category: "test",
  brainIds: [], authorId: "alice", forkCount: 0, createdAt: 1,
  milestones: [{ id: "m1", title: "Practice", order: 0, completed: false,
    cognitiveScenario: "Explain the concept", createdAt: 1, updatedAt: 1 }],
};
const bobPath: Pathway = { ...alicePath, id: "path-bob", title: "Bob path", authorId: "bob" };

let client: QueryClient;
let root: ReturnType<typeof createRoot>;
let element: HTMLDivElement;
let api: ReturnType<typeof usePathways>;

function Probe() {
  const value = usePathways();
  useEffect(() => { api = value; });
  return null;
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  state.user = { id: "alice", uid: "alice" };
  state.getAllStrict.mockResolvedValue([alicePath, bobPath, { ...alicePath, id: "legacy", authorId: "me" }]);
  state.getStrict.mockImplementation(async (_store: string, id: string) =>
    id === alicePath.id ? alicePath : id === bobPath.id ? bobPath : undefined);
  state.putStrict.mockResolvedValue(undefined);
  state.trackEvent.mockResolvedValue(undefined);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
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
  element.remove();
});

describe("pathway account ownership", () => {
  it("only lists records whose author is the active authenticated account", async () => {
    expect(api.pathways.map((pathway) => pathway.id)).toEqual(["path-alice"]);
  });

  it("rejects another account's milestone mutation before writing", async () => {
    await act(async () => {
      await expect(api.renameMilestone("path-bob", "m1", "Tampered")).rejects.toThrow(/not found/i);
    });
    expect(state.getStrict).toHaveBeenCalledWith("pathways", "path-bob");
    expect(state.putStrict).not.toHaveBeenCalled();
  });

  it("assigns the verified active owner rather than a caller-provided author", async () => {
    await act(async () => {
      await api.createPathway({
        title: "  New path ", description: " Example ", category: " Learning ", brainIds: [],
        authorId: "bob",
      } as unknown as Parameters<typeof api.createPathway>[0]);
    });
    const saved = state.putStrict.mock.calls[0][1] as Pathway;
    expect(saved.authorId).toBe("alice");
    expect(saved.title).toBe("New path");
    expect(saved.description).toBe("Example");
  });

  it("rejects scenario posts for another owner and persists valid posts under the verified owner", async () => {
    await act(async () => {
      await expect(api.postScenarioToFeed(alicePath, alicePath.milestones![0], "bob")).rejects.toThrow(/active account/i);
    });
    expect(state.putStrict).not.toHaveBeenCalled();

    state.trackEvent.mockRejectedValueOnce(new Error("analytics disabled"));
    await act(async () => {
      await api.postScenarioToFeed(alicePath, alicePath.milestones![0], "alice");
    });
    const savedPost = state.putStrict.mock.calls[0][1] as { userId: string; localOwnerId?: string };
    expect(savedPost.userId).toBe("alice");
    expect(savedPost.localOwnerId).toBe("alice");
  });
});
