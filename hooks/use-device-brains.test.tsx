/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice", displayName: "Alice", email: null } as null | {
    id: string;
    uid: string;
    displayName: string;
    email: null;
  },
  getAllStrict: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));

import { useDeviceBrains, type DeviceBrainPreview } from "./use-device-brains";

const brain = (over: Partial<Record<string, unknown>> & { id: string }) => ({
  title: "Title",
  category: "category",
  description: "",
  created_at: 0,
  root_node_id: null,
  ...over,
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let api!: { brains: DeviceBrainPreview[] };

function Probe() {
  const value = useDeviceBrains();
  useEffect(() => {
    api = value;
  });
  return null;
}

async function renderHook() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "alice", uid: "alice", displayName: "Alice", email: null };
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("useDeviceBrains", () => {
  it("returns only the signed-in account's own newest brains, capped at three", async () => {
    mock.getAllStrict.mockResolvedValue([
      brain({ id: "mine-old", title: "Older", localOwnerId: "alice", created_at: 10 }),
      brain({ id: "mine-new", title: "Newer", localOwnerId: "alice", created_at: 30 }),
      brain({ id: "mine-mid", title: "Middle", localOwnerId: "alice", created_at: 20 }),
      brain({ id: "mine-oldest", title: "Oldest", localOwnerId: "alice", created_at: 5 }),
      brain({ id: "theirs", title: "Not mine", localOwnerId: "bob", created_at: 99 }),
    ]);
    await renderHook();

    expect(api.brains.map((b) => b.id)).toEqual(["mine-new", "mine-mid", "mine-old"]);
    expect(api.brains.map((b) => b.title)).toEqual(["Newer", "Middle", "Older"]);
  });

  it("never surfaces development samples or cloud metadata stubs", async () => {
    mock.getAllStrict.mockResolvedValue([
      brain({ id: "sample", localOwnerId: "alice", isDevelopmentSample: true, created_at: 5 }),
      brain({ id: "stub", localOwnerId: "alice", __cloudMetadataOnly: true, created_at: 6 }),
      brain({ id: "real", localOwnerId: "alice", created_at: 1 }),
    ]);
    await renderHook();

    expect(api.brains.map((b) => b.id)).toEqual(["real"]);
  });

  it("fails closed for malformed and signed-out unowned rows", async () => {
    mock.user = null;
    mock.getAllStrict.mockResolvedValue([
      { id: "malformed", title: "Missing owner and shape" },
      brain({ id: "unowned", localOwnerId: undefined, title: "Legacy secret" }),
      brain({ id: "foreign", localOwnerId: "bob", title: "Foreign secret" }),
    ]);
    await renderHook();

    expect(api.brains).toEqual([]);
  });

  it("renders an empty list instead of throwing when storage is unavailable", async () => {
    mock.getAllStrict.mockRejectedValue(new Error("storage blocked"));
    await renderHook();

    expect(api.brains).toEqual([]);
  });
});
