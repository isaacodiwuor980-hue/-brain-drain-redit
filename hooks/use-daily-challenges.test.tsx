/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `useDailyChallenges` persistence rules:
 *   * a scenario the account wrote survives the next day, while yesterday's seed
 *     does not come back;
 *   * editing rewrites the same row — id, creation time and day are preserved —
 *     and refuses a row that belongs to another account.
 */

const mock = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice" } as { id: string; uid: string } | null,
  getAllStrict: vi.fn<(...args: unknown[]) => Promise<unknown[]>>(async () => []),
  putStrict: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  putAllStrict: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  deleteStrict: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
}));

vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: mock.user }) }));

const { useDailyChallenges } = await import("./use-daily-challenges");
const { formatLocalDate } = await import("../lib/local-date");

interface Api {
  challenges: { id: string; title: string; origin?: string; dateString: string }[];
  isLoading: boolean;
  updateChallenge: (id: string, challenge: unknown) => Promise<unknown>;
  deleteChallenge: (id: string) => Promise<string>;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let api!: Api;

function Probe() {
  const value = useDailyChallenges();
  useEffect(() => {
    api = value as unknown as Api;
  });
  return null;
}

async function render() {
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
  // Let the query settle.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// The hook dates seeds in local time; UTC differs for part of every day.
const today = formatLocalDate();

const challenge = (over: Record<string, unknown> = {}) => ({
  id: "scenario-1",
  localOwnerId: "alice",
  origin: "user" as const,
  dateString: "2026-01-05",
  title: "Sepsis triage",
  description: "User-created practice scenario",
  category: "Practice",
  difficulty: "beginner",
  type: "diagnostic_tree",
  scenarios: [
    {
      id: "s1",
      prompt: "Which reading is the blocker?",
      options: [
        { id: "a", label: "Platelets below 50", explanation: "", isCorrect: true },
        { id: "b", label: "Normal CRP", explanation: "", isCorrect: false },
      ],
    },
  ],
  rewardXp: 0,
  createdAt: 1,
  ...over,
});

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.user = { id: "alice", uid: "alice" };
  mock.getAllStrict.mockResolvedValue([challenge()]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("useDailyChallenges", () => {
  it("keeps a scenario written on an earlier day and does not hide it behind a seed", async () => {
    await render();
    expect(api.challenges.map((row) => row.id)).toContain("scenario-1");
  });

  it("still fills today's seeds once the written scenario is present", async () => {
    await render();
    // The old scenario no longer suppresses the daily set; seeds are added.
    expect(mock.putAllStrict).toHaveBeenCalled();
    const seeded = mock.putAllStrict.mock.calls.at(-1)?.[1] as {
      origin: string;
      dateString: string;
    }[];
    expect(seeded.every((row) => row.origin === "seed" && row.dateString === today)).toBe(true);
  });

  it("does not re-seed when today's set already exists", async () => {
    mock.getAllStrict.mockResolvedValue([
      challenge({ id: "seed-1", origin: "seed", dateString: today, description: "Daily drill" }),
    ]);
    await render();
    expect(mock.putAllStrict).not.toHaveBeenCalled();
  });

  it("rewrites the same row when a scenario is edited", async () => {
    await render();
    const updated = challenge({ title: "Sepsis triage, revised" });

    await act(async () => {
      await api.updateChallenge("scenario-1", updated);
    });

    expect(mock.putStrict).toHaveBeenCalledTimes(1);
    const [store, row] = mock.putStrict.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(store).toBe("daily_challenges");
    expect(row).toMatchObject({
      id: "scenario-1",
      title: "Sepsis triage, revised",
      origin: "user",
      dateString: "2026-01-05",
      createdAt: 1,
      rewardXp: 0,
    });
  });

  it("refuses to edit a scenario saved on another account", async () => {
    mock.getAllStrict.mockResolvedValue([challenge({ localOwnerId: "bob" })]);
    await render();

    await expect(
      act(async () => {
        await api.updateChallenge("scenario-1", challenge());
      }),
    ).rejects.toThrow(/not saved on this account/u);
    expect(mock.putStrict).not.toHaveBeenCalled();
  });

  it("refuses to edit while signed out", async () => {
    mock.user = null;
    await render();
    await expect(
      act(async () => {
        await api.updateChallenge("scenario-1", challenge());
      }),
    ).rejects.toThrow(/Sign in/u);
  });
});

describe("deleting a saved scenario", () => {
  it("removes the row this account owns", async () => {
    await render();
    await act(async () => {
      await api.deleteChallenge("scenario-1");
    });
    expect(mock.deleteStrict).toHaveBeenCalledWith("daily_challenges", "scenario-1");
  });

  it("refuses to delete a row saved on another account", async () => {
    mock.getAllStrict.mockResolvedValue([challenge({ localOwnerId: "bob" })]);
    await render();

    await expect(
      act(async () => {
        await api.deleteChallenge("scenario-1");
      }),
    ).rejects.toThrow(/not saved on this account/u);
    expect(mock.deleteStrict).not.toHaveBeenCalled();
  });
});
