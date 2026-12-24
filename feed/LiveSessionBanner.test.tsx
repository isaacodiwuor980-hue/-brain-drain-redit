/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice", displayName: "Alice", email: null } as null | {
    id: string;
    uid: string;
    displayName: string;
    email: null;
  },
  put: vi.fn(),
  putStrict: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("@/hooks/use-active-sessions", () => ({
  useActiveSessions: () => ({ sessions: [], isLoading: false }),
}));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("@/runtime/RealtimeSessionView", () => ({ RealtimeSessionView: () => null }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/device", () => ({ triggerHaptic: vi.fn() }));

import { LiveSessionBanner } from "./LiveSessionBanner";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "alice", uid: "alice", displayName: "Alice", email: null };
  mock.put.mockResolvedValue(undefined);
  mock.putStrict.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("hosting a local session", () => {
  it("describes the empty state as a local preview, not a realtime service", async () => {
    await act(async () => {
      root.render(<LiveSessionBanner />);
    });

    expect(container.textContent).toContain("Local session preview");
    expect(container.textContent).toContain("no realtime connection is available");
    expect(container.textContent).not.toContain("collaborate in real time");
  });

  it("persists one host under the active account ID and reports durability", async () => {
    await act(async () => {
      root.render(<LiveSessionBanner />);
    });

    const hostButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Host"),
    );
    expect(hostButton).toBeTruthy();
    await act(async () => {
      hostButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    expect(mock.putStrict).toHaveBeenCalledTimes(1);
    const [store, session] = mock.putStrict.mock.calls[0] as unknown as [
      string,
      { hostUserId: string; participants: Record<string, { userId: string; role: string }> },
    ];
    expect(store).toBe("realtime_sessions");
    expect(session.hostUserId).toBe("alice");
    expect(Object.keys(session.participants)).toEqual(["alice"]);
    expect(session.participants.alice).toMatchObject({ userId: "alice", role: "host" });
    expect(mock.put).not.toHaveBeenCalled();
  });

  it("requires an account before hosting", async () => {
    mock.user = null;
    await act(async () => {
      root.render(<LiveSessionBanner />);
    });

    const hostButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Sign in to host"),
    ) as HTMLButtonElement | undefined;
    expect(hostButton?.disabled).toBe(true);
    await act(async () => {
      hostButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("allows only one write while hosting is pending", async () => {
    let finishWrite!: () => void;
    mock.putStrict.mockReturnValue(new Promise<void>((resolve) => {
      finishWrite = resolve;
    }));
    await act(async () => {
      root.render(<LiveSessionBanner />);
    });
    const hostButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Host"),
    );
    expect(hostButton).toBeTruthy();

    await act(async () => {
      hostButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      hostButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(mock.putStrict).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishWrite();
      await Promise.resolve();
    });
  });
});
