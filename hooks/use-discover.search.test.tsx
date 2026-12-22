/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  apiBaseUrl: "",
  apiEnabled: true,
  followingFeed: false,
  fetchMock: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  env: {
    get apiBaseUrl() { return state.apiBaseUrl; },
    get apiEnabled() { return state.apiEnabled; },
    features: { get followingFeed() { return state.followingFeed; } },
  },
}));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "alice", uid: "alice" } }),
}));
vi.mock("@/lib/verified-auth-token", () => ({
  getVerifiedAuthToken: async () => "token",
}));

import { useUserSearch, USER_SEARCH_DEBOUNCE_MS, USER_SEARCH_MIN_LENGTH } from "./use-discover";

let queryClient: QueryClient;
let root: ReturnType<typeof createRoot>;
let element: HTMLDivElement;
let api: ReturnType<typeof useUserSearch>;

function Probe({ query }: { query: string }) {
  const value = useUserSearch(query);
  useEffect(() => { api = value; });
  return null;
}

async function mount(query: string) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe query={query} />
      </QueryClientProvider>,
    );
  });
}

async function settle(ms = USER_SEARCH_DEBOUNCE_MS + 50) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  state.apiBaseUrl = "";
  state.apiEnabled = true;
  state.fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ results: [{ id: "u2", username: "bob", displayName: "Bob", avatarUrl: null, followerCount: 1 }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", state.fetchMock);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  element.remove();
  vi.unstubAllGlobals();
});

describe("useUserSearch", () => {
  it("does not query below the 3-character minimum", async () => {
    expect(USER_SEARCH_MIN_LENGTH).toBe(3);
    await mount("ab");
    await settle();
    expect(state.fetchMock).not.toHaveBeenCalled();
    expect(api.fetchStatus).toBe("idle");
  });

  it("ignores surrounding whitespace when measuring the minimum", async () => {
    await mount("  ab  ");
    await settle();
    expect(state.fetchMock).not.toHaveBeenCalled();
  });

  it("debounces a burst of typing into a single search request", async () => {
    state.fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ results: [] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    await mount("a");
    await mount("al");
    await mount("ali");
    await mount("alic");
    await mount("alice");
    await settle();
    expect(state.fetchMock).toHaveBeenCalledTimes(1);
    expect(String(state.fetchMock.mock.calls[0][0])).toContain("q=alice");
  });

  it("resolves the request against the configured API base URL", async () => {
    state.apiBaseUrl = "https://api.example.test";
    await mount("alice");
    await settle();
    expect(String(state.fetchMock.mock.calls[0][0])).toBe(
      "https://api.example.test/api/discover/search-users?q=alice",
    );
    expect(state.fetchMock.mock.calls[0][1]).toMatchObject({ cache: "no-store" });
  });

  it("returns the results array from a successful response", async () => {
    await mount("alice");
    await settle();
    expect(api.data).toEqual([
      { id: "u2", username: "bob", displayName: "Bob", avatarUrl: null, followerCount: 1 },
    ]);
    expect(api.isError).toBe(false);
  });

  it("reports an outage as an error instead of a false empty list", async () => {
    state.fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "User search unavailable" }), {
        status: 502,
        headers: { "content-type": "application/json" },
      }),
    );
    await mount("alice");
    await settle();
    expect(api.isError).toBe(true);
    expect(api.error?.message).toBe("User search unavailable");
    expect(api.data).toBeUndefined();
  });

  it("rejects a malformed response body rather than rendering undefined results", async () => {
    state.fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ results: "nope" }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    await mount("alice");
    await settle();
    expect(api.isError).toBe(true);
    expect(api.error?.message).toBe("Invalid people search response.");
  });

  it("fails clearly in a local-only build without calling the network", async () => {
    state.apiEnabled = false;
    await mount("alice");
    await settle();
    expect(state.fetchMock).not.toHaveBeenCalled();
    expect(api.isError).toBe(true);
    expect(api.error?.message).toBe("People search is unavailable in this build.");
  });
});
