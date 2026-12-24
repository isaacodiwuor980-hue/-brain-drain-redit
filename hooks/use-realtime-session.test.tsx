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
  getStrict: vi.fn(),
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

function Probe({ sessionId = "session-1" }: { sessionId?: string | null }) {
  const value = useRealtimeSession(sessionId);
  useEffect(() => {
    api = value;
  });
  return null;
}

async function renderHook(sessionId: string | null = "session-1") {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<Probe sessionId={sessionId} />);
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
  mock.getStrict.mockImplementation((store: string, id: string) => mock.get(store, id));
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
      await expect(api.navigateNode("node-1")).rejects.toThrow(/access/i);
    });
    expect(mock.put).not.toHaveBeenCalled();
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("rejects a malformed cached session instead of exposing it", async () => {
    mock.getStrict.mockResolvedValue({ ...session("alice"), participants: null });
    await renderHook();

    expect(api.session).toBeNull();
    expect(api.error).toMatch(/malformed/i);
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("does not turn a strict storage failure into a session", async () => {
    mock.getStrict.mockRejectedValue(new Error("storage blocked"));
    await renderHook();

    expect(api.session).toBeNull();
    expect(api.error).toMatch(/storage blocked/i);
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

  it("rejects a stale mutation callback after the account changes", async () => {
    mock.get.mockResolvedValue(session("alice"));
    await renderHook();
    const staleNavigate = api.navigateNode;

    mock.user = { id: "bob", uid: "bob", displayName: "Bob", email: null };
    mock.get.mockResolvedValue(undefined);
    await act(async () => {
      root.render(<Probe sessionId="session-1" />);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(api.session).toBeNull();

    await act(async () => {
      await expect(staleNavigate("node-1")).rejects.toThrow(/access/i);
    });
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("rejects a stale mutation callback after the session ID changes", async () => {
    mock.get.mockImplementation((_store: string, id: string) =>
      Promise.resolve(id === "session-1" ? session("alice") : { ...session("alice"), id }),
    );
    await renderHook("session-1");
    const staleNavigate = api.navigateNode;

    await act(async () => {
      root.render(<Probe sessionId="session-2" />);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(api.session?.id).toBe("session-2");

    await act(async () => {
      await expect(staleNavigate("node-1")).rejects.toThrow(/access|changed/i);
    });
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("does not restore a pending read after the session ID is cleared", async () => {
    let resolveRead!: (value: RealtimeSession | undefined) => void;
    mock.get.mockReturnValue(new Promise((resolve) => {
      resolveRead = resolve;
    }));
    await renderHook();

    await act(async () => {
      root.render(<Probe sessionId={null} />);
    });
    await act(async () => {
      resolveRead(session("alice"));
      await Promise.resolve();
    });

    expect(api.session).toBeNull();
    expect(api.error).toBeNull();
  });
});
