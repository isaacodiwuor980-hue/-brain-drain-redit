/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeSession } from "@/lib/extension-types";

const mock = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice", displayName: "Alice", email: null } as null | {
    id: string;
    uid: string;
    displayName: string;
    email: null;
  },
  get: vi.fn(),
  put: vi.fn(),
  putStrict: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));

import { useRealtimeSession } from "./use-realtime-session";

const session = (hostUserId: string): RealtimeSession => ({
  id: "session-1",
  title: "Stored session",
  brainId: "",
  hostUserId,
  status: "active",
  activeNodeId: "",
  participants: {},
  createdAt: 1,
  updatedAt: 2,
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let api!: ReturnType<typeof useRealtimeSession>;

function Probe() {
  const value = useRealtimeSession("session-1");
  useEffect(() => {
    api = value;
  });
  return null;
}

async function renderHook() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<Probe />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "alice", uid: "alice", displayName: "Alice", email: null };
  mock.get.mockResolvedValue(undefined);
  mock.put.mockResolvedValue(undefined);
  mock.putStrict.mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("stored realtime session access", () => {
  it("reports a missing session without creating a fallback record", async () => {
    await renderHook();

    expect(api.session).toBeNull();
    expect(api.error).toMatch(/not found/i);
    expect(mock.put).not.toHaveBeenCalled();
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("does not expose or mutate another account's stored session", async () => {
    mock.get.mockResolvedValue(session("bob"));
    await renderHook();

    expect(api.session).toBeNull();
    expect(api.error).toMatch(/access/i);
    expect(mock.put).not.toHaveBeenCalled();

    await act(async () => {
      await api.navigateNode("node-1");
    });
    expect(mock.put).not.toHaveBeenCalled();
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("loads a session owned by the active account", async () => {
    mock.get.mockResolvedValue(session("alice"));
    await renderHook();

    expect(api.session?.id).toBe("session-1");
    expect(api.error).toBeNull();

    await act(async () => {
      await api.navigateNode("node-1");
    });
    expect(mock.putStrict).toHaveBeenCalledWith(
      "realtime_sessions",
      expect.objectContaining({ id: "session-1", activeNodeId: "node-1" }),
    );
  });
});
