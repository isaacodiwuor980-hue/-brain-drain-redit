/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  stories: [] as Array<{ id: string; userId: string; type: string; content: string; expiresAt: number }>,
  addStory: vi.fn(),
}));

vi.mock("@/hooks/use-stories", () => ({
  useStories: () => ({ stories: m.stories, addStory: m.addStory }),
}));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "alice", displayName: "Alice" } }),
}));
vi.mock("@/hooks/use-database", () => ({
  useDatabase: () => ({ brains: [] }),
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

import { ProfileNote } from "./ProfileNote";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  setHidden(false);
  m.stories = [
    {
      id: "note-1",
      userId: "alice",
      type: "note",
      content: "Short-lived note",
      expiresAt: 1_700_000_000_000 + 30_000,
    },
  ];
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ProfileNote visibility-paused expiry clock", () => {
  it("pauses background 60s polling while document.hidden and refreshes expiry on return", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root.render(<ProfileNote />);
    });
    expect(container.textContent).toContain("Short-lived note");

    // Hide the tab — the background interval must stop cleanly.
    const clearsBeforeHide = clearSpy.mock.calls.length;
    await act(async () => {
      setHidden(true);
    });
    expect(clearSpy.mock.calls.length).toBeGreaterThan(clearsBeforeHide);

    // Advance past note expiry while hidden; hidden tab does not poll.
    await act(async () => {
      vi.advanceTimersByTime(120_000);
    });
    expect(container.textContent).toContain("Short-lived note");

    // Return to foreground: useVisibleInterval fires immediately and clears the expired note.
    await act(async () => {
      setHidden(false);
    });
    expect(container.textContent).not.toContain("Short-lived note");
    expect(container.textContent).toContain("Note");
  });
});
