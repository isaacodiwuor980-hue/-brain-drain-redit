/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice", displayName: "Alice", username: "alice", email: null, photoURL: null } as null | { id: string; uid: string; displayName: string; username: string; email: null; photoURL: null },
  getAllStrict: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  deleteStrict: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));

import { useHabits } from "./use-habits";

const aliceHabit = {
  id: "alice-habit", authorId: "alice", newRoutine: "Read", anchorHabit: "Breakfast",
  timing: "after" as const, reward: "Tea", topic: "learning", completionLog: [],
  targetStreak: 7, status: "private" as const, createdAt: 1,
};
const bobHabit = { ...aliceHabit, id: "bob-habit", authorId: "bob" };
const legacyHabit = { ...aliceHabit, id: "legacy-habit", authorId: undefined };

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
let api!: ReturnType<typeof useHabits>;

function Probe() {
  const value = useHabits();
  useEffect(() => { api = value; });
  return null;
}
async function renderHook() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "alice", uid: "alice", displayName: "Alice", username: "alice", email: null, photoURL: null };
  mock.getAllStrict.mockResolvedValue([aliceHabit, bobHabit, legacyHabit]);
  mock.getStrict.mockResolvedValue(aliceHabit);
  mock.putStrict.mockResolvedValue(undefined);
  mock.deleteStrict.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  client?.clear();
  vi.unstubAllGlobals();
});

describe("account-scoped local habits and publishing controls", () => {
  it("shows only habits owned by the active account and retains legacy records", async () => {
    await renderHook();
    expect(api.habits.map((habit) => habit.id)).toEqual(["alice-habit"]);
    expect(mock.getAllStrict).toHaveBeenCalledWith("habits");
  });

  it("uses a different query scope for a different account", async () => {
    await renderHook();
    expect(api.habits.map((habit) => habit.id)).toEqual(["alice-habit"]);
    await act(async () => root.unmount());
    mock.user = { id: "bob", uid: "bob", displayName: "Bob", username: "bob", email: null, photoURL: null };
    await renderHook();
    expect(api.habits.map((habit) => habit.id)).toEqual(["bob-habit"]);
  });

  it("writes a newly created habit with the verified active local owner", async () => {
    await renderHook();
    await act(async () => {
      await api.createHabit({ newRoutine: "Walk", anchorHabit: "Lunch", timing: "after", reward: "Fresh air", topic: "health" });
    });
    expect(mock.putStrict).toHaveBeenCalledWith("habits", expect.objectContaining({ authorId: "alice", status: "private" }));
  });

  it("does not publish a habit from an untrusted client reviewer", async () => {
    await renderHook();
    await act(async () => {
      await expect(api.approveAndPublish({ habitId: "alice-habit", reviewerId: "self" }))
        .rejects.toThrow("server-side moderation is verified");
    });
    expect(mock.getStrict).not.toHaveBeenCalled();
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("does not fall back to cached local published records when public search is unavailable", async () => {
    await renderHook();
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    vi.stubGlobal("fetch", fetchMock);
    mock.getAllStrict.mockClear();
    await act(async () => {
      await expect(api.searchPublic({ query: "read" })).rejects.toThrow("Habit search is temporarily unavailable");
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(mock.getAllStrict).not.toHaveBeenCalled();
  });

  it("refuses mutation of a habit owned by a different account", async () => {
    await renderHook();
    mock.getStrict.mockResolvedValueOnce(bobHabit);
    await act(async () => {
      await expect(api.markCompletedToday("bob-habit")).rejects.toThrow("Habit not found");
    });
    expect(mock.putStrict).not.toHaveBeenCalled();
  });
});
