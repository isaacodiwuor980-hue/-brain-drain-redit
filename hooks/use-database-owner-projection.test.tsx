/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getAllStrict: vi.fn(),
  listBrains: vi.fn(),
  isBrainsError: vi.fn(),
  token: vi.fn(),
  user: { id: "owner", uid: "owner" } as null | { id: string; uid: string },
  toast: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: { getAllStrict: m.getAllStrict } }));
vi.mock("@/lib/env", () => ({ env: { apiEnabled: true } }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/lib/api/brains", () => ({ listBrains: m.listBrains, isBrainsError: m.isBrainsError }));
vi.mock("@/lib/verified-auth-token", () => ({ getVerifiedAuthToken: m.token }));
vi.mock("@/lib/load-brain-data", () => ({ loadBrainData: vi.fn() }));
vi.mock("@/lib/delete-brain", () => ({ deleteBrainData: vi.fn() }));
vi.mock("@/lib/brain-local-export", () => ({ collectLocalBrainExport: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));

import { useDatabase } from "./use-database";

const owned = {
  id: "local",
  title: "Owned local",
  localOwnerId: "owner",
  category: "",
  description: "",
  created_at: 1,
  root_node_id: null,
};
const foreign = { ...owned, id: "foreign", localOwnerId: "other", title: "Foreign secret" };
const cloud = { ...owned, id: "cloud", title: "Cloud response", isPublic: false, authorId: "owner" };

let api: ReturnType<typeof useDatabase>;
let client: QueryClient;
let root: ReturnType<typeof createRoot>;
let element: HTMLDivElement;

function Probe() {
  const value = useDatabase();
  useEffect(() => { api = value; });
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: "owner", uid: "owner" };
  m.getAllStrict.mockResolvedValue([
    owned,
    foreign,
    { id: "malformed" },
    { id: "stub", title: "Cloud stub", __cloudMetadataOnly: true },
  ]);
  m.token.mockResolvedValue("token");
  m.isBrainsError.mockImplementation((error: { status?: number }, status?: number) =>
    status === undefined ? Boolean(error.status) : error.status === status,
  );
  m.listBrains.mockResolvedValue({ brains: [cloud], hasMore: false, source: "supabase" });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  element.remove();
});

async function renderHook() {
  await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
  await act(async () => { await vi.waitFor(() => expect(api.brains.length).toBeGreaterThan(0)); });
}

describe("useDatabase editable projection", () => {
  it("marks cloud rows and excludes foreign, malformed and cloud data from localBrains", async () => {
    await renderHook();
    expect(api.brains.find((brain) => brain.id === "cloud")).toMatchObject({ __cloudMetadataOnly: true });
    expect(api.localBrains.map((brain) => brain.id)).toEqual(["local"]);
    expect(api.localBrains.some((brain) => brain.id === "foreign" || brain.id === "cloud")).toBe(false);
  });

  it("fails closed when a private foreign row is returned for the public list", async () => {
    m.listBrains
      .mockRejectedValueOnce({ status: 401 })
      .mockResolvedValueOnce({ brains: [{ ...cloud, id: "public", isPublic: false, authorId: "other" }], hasMore: false, source: "supabase" });
    await renderHook();
    await act(async () => { await vi.waitFor(() => expect(m.listBrains).toHaveBeenCalledTimes(2)); });
    expect(api.brains.find((brain) => brain.id === "public")).toBeUndefined();
  });

  it("keeps the 401 public fallback read-only", async () => {
    m.listBrains
      .mockRejectedValueOnce({ status: 401 })
      .mockResolvedValueOnce({ brains: [{ ...cloud, id: "public", isPublic: true, authorId: "other" }], hasMore: false, source: "supabase" });
    await renderHook();
    await act(async () => { await vi.waitFor(() => expect(m.listBrains).toHaveBeenCalledTimes(2)); });
    expect(api.brains.find((brain) => brain.id === "public")).toMatchObject({ __cloudMetadataOnly: true });
    expect(api.localBrains.map((brain) => brain.id)).toEqual(["local"]);
  });
});
