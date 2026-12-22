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

import { useFollowUser, useUnfollowUser } from "./use-discover";

let queryClient: QueryClient;
let root: ReturnType<typeof createRoot>;
let element: HTMLDivElement;
let follow: ReturnType<typeof useFollowUser>;
let unfollow: ReturnType<typeof useUnfollowUser>;

function Probe() {
  const followValue = useFollowUser();
  const unfollowValue = useUnfollowUser();
  useEffect(() => { follow = followValue; unfollow = unfollowValue; });
  return null;
}

async function mount() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );
  });
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  state.apiBaseUrl = "";
  state.apiEnabled = true;
  state.followingFeed = false;
  state.fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ userId: "u2", isFollowing: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", state.fetchMock);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await mount();
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  element.remove();
  vi.unstubAllGlobals();
});

describe("follow / unfollow gating", () => {
  it("blocks a positive follow while the following release gate is off", async () => {
    await expect(follow.mutateAsync("u2")).rejects.toThrow(
      "Following is not enabled on this deployment.",
    );
    expect(state.fetchMock).not.toHaveBeenCalled();
  });

  it("still allows unfollow while the following release gate is off", async () => {
    // Removing a follow edge is relationship erasure; the server lets
    // `following:false` through its gates and the client must match, or a
    // previously followed account could never be unfollowed after the flag
    // closes.
    await act(async () => {
      await unfollow.mutateAsync("u2");
    });
    expect(state.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = state.fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/discover/follow");
    expect(init).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({ Authorization: "Bearer token" }),
    });
    expect(JSON.parse(String(init.body))).toEqual({ userId: "u2", following: false });
  });

  it("rejects an unconfirmed follow state from the server", async () => {
    state.followingFeed = true;
    state.fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ userId: "u2", isFollowing: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(follow.mutateAsync("u2")).rejects.toThrow(
      "Follow state was not confirmed by the server.",
    );
  });
});
