/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice" } as null | { id: string; uid: string },
  getAllStrict: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  putAllStrict: vi.fn(),
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("@/lib/db", () => ({ idb: {
  getAllStrict: state.getAllStrict,
  getStrict: state.getStrict,
  putStrict: state.putStrict,
  putAllStrict: state.putAllStrict,
} }));

import { useCommunities } from "./use-communities";

const aliceCircle = { id: "alice-circle", name: "Alice Circle", localOwnerId: "alice", privacy: "public", joinStatus: "not_member" };
const bobCircle = { id: "bob-circle", name: "Bob Circle", localOwnerId: "bob", privacy: "public", joinStatus: "not_member" };
const legacyCircle = { id: "legacy-circle", name: "Unowned Legacy", joinStatus: "member" };

let queryClient: QueryClient;
let root: ReturnType<typeof createRoot>;
let element: HTMLDivElement;
let api: ReturnType<typeof useCommunities>;

function Probe() {
  const value = useCommunities();
  useEffect(() => { api = value; });
  return null;
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  state.user = { id: "alice", uid: "alice" };
  state.getAllStrict.mockResolvedValue([aliceCircle, bobCircle, legacyCircle]);
  state.getStrict.mockImplementation(async (_store: string, id: string) =>
    id === aliceCircle.id ? aliceCircle : id === bobCircle.id ? bobCircle : id === legacyCircle.id ? legacyCircle : undefined);
  state.putStrict.mockResolvedValue(undefined);
  state.putAllStrict.mockResolvedValue(undefined);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => {
    root.render(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  element.remove();
});

describe("account-scoped local Circle membership state", () => {
  it("shows only Circles owned by the active account and withholds legacy unowned records", () => {
    expect(api.communities.map((circle) => circle.id)).toEqual(["alice-circle"]);
  });

  it("hides the previous account's Circle state immediately during account switching", async () => {
    await act(async () => {
      state.user = { id: "bob", uid: "bob" };
      root.render(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>);
    });
    expect(api.communities.every((circle) => circle.localOwnerId === "bob")).toBe(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(api.communities.map((circle) => circle.id)).toEqual(["bob-circle"]);
  });

  it("rejects joining another account's local Circle", async () => {
    await act(async () => {
      await expect(api.joinCommunity("bob-circle")).rejects.toThrow(/active account/i);
    });
    expect(state.putStrict).not.toHaveBeenCalled();
  });

  it("persists membership changes only on the active account's Circle record", async () => {
    await act(async () => { await api.joinCommunity("alice-circle"); });
    expect(state.putStrict).toHaveBeenCalledWith("communities", expect.objectContaining({
      id: "alice-circle", localOwnerId: "alice", joinStatus: "member",
    }));
  });
});
