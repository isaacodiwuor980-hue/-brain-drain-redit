/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeSession } from "@/lib/extension-types";

const mock = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice", displayName: "Alice", email: null } as null | {
    id: string;
    uid: string;
    displayName: string;
    email: null;
  },
  getAllStrict: vi.fn(),
  putAllStrict: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));

import { useActiveSessions } from "./use-active-sessions";

const session = (
  id: string,
  hostUserId: string,
  status: "active" | "concluded" = "active",
): RealtimeSession => ({
  id,
  title: `Session ${id}`,
  brainId: "",
  hostUserId,
  status,
  activeNodeId: "",
  participants: {},
  createdAt: 1,
  updatedAt: 2,
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let api!: ReturnType<typeof useActiveSessions>;

function Probe() {
  const value = useActiveSessions();
  useEffect(() => {
    api = value;
  });
  return null;
}

async function renderHook() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "alice", uid: "alice", displayName: "Alice", email: null };
  mock.getAllStrict.mockResolvedValue([]);
  mock.putAllStrict.mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("active local sessions", () => {
  it("keeps empty storage empty instead of creating a demonstration session", async () => {
    await renderHook();

    expect(api.sessions).toEqual([]);
    expect(mock.putAllStrict).not.toHaveBeenCalled();
  });

  it("returns only active sessions owned by the active account", async () => {
    mock.getAllStrict.mockResolvedValue([
      session("alice-active", "alice"),
      session("bob-active", "bob"),
      session("alice-concluded", "alice", "concluded"),
    ]);
    await renderHook();

    expect(api.sessions.map((item) => item.id)).toEqual(["alice-active"]);
    expect(mock.putAllStrict).not.toHaveBeenCalled();
  });

  it("does not expose legacy owner records while no account is available", async () => {
    mock.user = null;
    mock.getAllStrict.mockResolvedValue([
      session("legacy-shared", "me"),
      session("alice-active", "alice"),
    ]);
    await renderHook();

    expect(api.sessions).toEqual([]);
    expect(mock.getAllStrict).not.toHaveBeenCalled();
  });
});
