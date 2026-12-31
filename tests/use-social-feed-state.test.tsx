/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fetchFeed: vi.fn(),
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "u1", id: "u1" } }),
}));
vi.mock("@/hooks/use-online-status", () => ({
  useOnlineStatus: () => "online",
}));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock("@/lib/env", () => ({
  env: {
    apiEnabled: true,
    features: {
      sharedPosts: true,
      tsrgLive: false,
      weightedVoting: false,
    },
  },
}));
vi.mock("@/lib/api/feed", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/feed")>();
  return {
    ...actual,
    fetchFeed: state.fetchFeed,
  };
});

import { ApiError } from "@/lib/api-client";
import { useSocial } from "@/hooks/use-social";

afterEach(() => {
  vi.clearAllMocks();
});

describe("useSocial feedFailed state isolation", () => {
  it("resets feedFailed when switching from a failing For You feed to an expected 401 Following feed", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    state.fetchFeed.mockImplementation(async ({ mode }: { mode: string }) => {
      if (mode === "foryou") throw new ApiError("Service unavailable", 503);
      throw new ApiError("Authentication required", 401);
    });

    let latest!: ReturnType<typeof useSocial>;
    function Probe({ mode }: { mode: "foryou" | "following" }) {
      const value = useSocial(mode, null);
      useEffect(() => {
        latest = value;
      });
      return null;
    }

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <Probe mode="foryou" />
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(latest.feedFailed).toBe(true);

      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <Probe mode="following" />
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(latest.feedFailed).toBe(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      client.clear();
    }
  });
});
