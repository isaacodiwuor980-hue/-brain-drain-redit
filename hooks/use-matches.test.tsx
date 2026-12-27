/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Client contract for the mutual-match daily list + Confirm Mutual Help:
 * every gate (API base, VITE_ENABLE_MUTUAL_MATCH, signed-in non-guest
 * owner) must park the query without a single fetch, a server 404 (feature
 * off upstream) must resolve dark as [] rather than erroring, and the
 * handshake mutation must POST the pair, validate the outcome, and
 * invalidate the daily list so button state returns authoritative.
 */

const m = vi.hoisted(() => ({
  user: { id: "alice", uid: "alice" } as { id: string; uid: string } | null,
  env: {
    apiBaseUrl: "",
    apiEnabled: true,
    features: { mutualMatch: true },
  } as { apiBaseUrl?: string; apiEnabled: boolean; features: { mutualMatch: boolean } },
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: m.user }),
}));
vi.mock("@/lib/env", () => ({
  get env() {
    return m.env;
  },
}));
vi.mock("@/lib/verified-auth-token", () => ({
  getVerifiedAuthToken: vi.fn(async () => "test-token"),
}));

import { useConfirmMutualHelp, useDailyMatches } from "./use-matches";

const matchItem = {
  userId: "00000000-0000-4000-8000-00000000000a",
  username: "amina",
  displayName: "Amina",
  avatarUrl: null,
  score: 0.87,
  breakdown: { mutualUtility: 0.9, proximity: 0.8, oceanAndStyle: 0.7, chronotype: 0.6, trust: 0.5 },
  isMutual: true,
  matchedTags: ["farming"],
  distanceMeters: 600,
  reasons: ["You both offer farming help"],
  handshake: "none",
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
let api!: {
  daily: ReturnType<typeof useDailyMatches>;
  confirm: ReturnType<typeof useConfirmMutualHelp>;
};

function Probe() {
  const daily = useDailyMatches(5);
  const confirm = useConfirmMutualHelp();
  useEffect(() => {
    api = { daily, confirm };
  });
  return null;
}

async function renderHook(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
}

async function teardown() {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
}

function jsonResponse(payload: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  m.user = { id: "alice", uid: "alice" };
  m.env.apiBaseUrl = "";
  m.env.apiEnabled = true;
  m.env.features.mutualMatch = true;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useDailyMatches gating", () => {
  it("never fetches when VITE_ENABLE_MUTUAL_MATCH is off", async () => {
    m.env.features.mutualMatch = false;
    const fetchMock = vi.fn(async () => jsonResponse({ matches: [matchItem] }));
    await renderHook(fetchMock);
    expect(api.daily.isFetched).toBe(false);
    expect(api.daily.data).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    await teardown();
  });

  it("never fetches when the API is disabled", async () => {
    m.env.apiEnabled = false;
    const fetchMock = vi.fn(async () => jsonResponse({ matches: [matchItem] }));
    await renderHook(fetchMock);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.daily.data).toBeUndefined();
    await teardown();
  });

  it("never fetches for guest sessions", async () => {
    m.user = { id: "guest:abc", uid: "guest:abc" };
    const fetchMock = vi.fn(async () => jsonResponse({ matches: [matchItem] }));
    await renderHook(fetchMock);
    expect(fetchMock).not.toHaveBeenCalled();
    await teardown();
  });

  it("resolves a server 404 (feature off upstream) to a dark empty list", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: "disabled", code: "FEATURE_DISABLED" }, 404));
    await renderHook(fetchMock);
    expect(api.daily.data).toEqual([]);
    expect(api.daily.isError).toBe(false);
    await teardown();
  });

  it("returns the ranked items from the daily route", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      expect(String(input)).toBe("/api/matches/daily?limit=5");
      return jsonResponse({ matches: [matchItem], source: "supabase", generatedAt: "now" });
    });
    await renderHook(fetchMock);
    expect(api.daily.data).toHaveLength(1);
    expect(api.daily.data?.[0].userId).toBe(matchItem.userId);
    expect(api.daily.data?.[0].handshake).toBe("none");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ headers: { Authorization: "Bearer test-token" } });
    await teardown();
  });

  it("surfaces non-404 failures as query errors instead of empty lists", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: "nope" }, 503));
    await renderHook(fetchMock);
    expect(api.daily.data).toBeUndefined();
    expect(api.daily.error).toBeInstanceOf(Error);
    await teardown();
  });
});

describe("useConfirmMutualHelp", () => {
  it("POSTs the pair, accepts a confirmed outcome, and invalidates the daily list", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/matches/daily")) return jsonResponse({ matches: [matchItem] });
      expect(String(input)).toBe("/api/matches/handshake");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ userId: matchItem.userId });
      return jsonResponse({ status: "confirmed", source: "supabase" });
    });
    await renderHook(fetchMock);
    await act(async () => {
      await api.confirm.mutateAsync(matchItem.userId);
    });
    // Invalidation of the mounted query shows up as an immediate refetch.
    const dailyCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes("/matches/daily"));
    expect(dailyCalls.length).toBe(2);
    const handshakeCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes("/matches/handshake"));
    expect(handshakeCalls).toHaveLength(1);
    await teardown();
  });

  it("maps an initiated outcome through without erroring", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/matches/daily")
        ? jsonResponse({ matches: [matchItem] })
        : jsonResponse({ status: "initiated", source: "supabase" }),
    );
    await renderHook(fetchMock);
    let result!: { status: string };
    await act(async () => {
      result = await api.confirm.mutateAsync(matchItem.userId);
    });
    expect(result.status).toBe("initiated");
    await teardown();
  });

  it("surfaces the server's handshake error message (blocked pair, etc.)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/matches/daily")
        ? jsonResponse({ matches: [matchItem] })
        : jsonResponse({ error: "Handshake unavailable for this account", code: "HANDSHAKE_BLOCKED" }, 403),
    );
    await renderHook(fetchMock);
    await act(async () => {
      await expect(api.confirm.mutateAsync(matchItem.userId)).rejects.toThrow(
        "Handshake unavailable for this account",
      );
    });
    await teardown();
  });

  it("rejects unconfirmed server outcomes", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/matches/daily")
        ? jsonResponse({ matches: [matchItem] })
        : jsonResponse({ status: "sideways" }),
    );
    await renderHook(fetchMock);
    await act(async () => {
      await expect(api.confirm.mutateAsync(matchItem.userId)).rejects.toThrow(
        "Handshake outcome was not confirmed by the server.",
      );
    });
    await teardown();
  });

  it("prefixes env.apiBaseUrl for both daily reads and handshake writes when configured", async () => {
    m.env.apiBaseUrl = "https://api.example.test";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/matches/daily")
        ? jsonResponse({ matches: [matchItem] })
        : jsonResponse({ status: "initiated" }),
    );
    await renderHook(fetchMock);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.example.test/api/matches/daily?limit=5");
    await act(async () => {
      await api.confirm.mutateAsync(matchItem.userId);
    });
    expect(String(fetchMock.mock.calls[1][0])).toBe("https://api.example.test/api/matches/handshake");
    await teardown();
  });

  it("never fetches for guests or gate-off deployments", async () => {
    m.user = { id: "guest-abc", uid: "guest-abc" };
    let fetchMock = vi.fn(async () => jsonResponse({ status: "initiated" }));
    await renderHook(fetchMock);
    await act(async () => {
      await expect(api.confirm.mutateAsync(matchItem.userId)).rejects.toThrow("Sign in to confirm mutual help.");
    });
    expect(fetchMock).not.toHaveBeenCalled();
    await teardown();

    m.user = { id: "alice", uid: "alice" };
    m.env.features.mutualMatch = false;
    fetchMock = vi.fn(async () => jsonResponse({ status: "initiated" }));
    await renderHook(fetchMock);
    await act(async () => {
      await expect(api.confirm.mutateAsync(matchItem.userId)).rejects.toThrow(
        "Mutual matching is not enabled on this deployment.",
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();
    await teardown();
  });
});
