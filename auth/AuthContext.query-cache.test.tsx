/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F7: signing out (or switching accounts in the same tab) must drop every
 * cached query result. Without this, non-owner-scoped keys such as
 * ["discover"] or ["user-search"] can outlive the account that fetched them
 * for the QueryClient's 30-minute gcTime.
 */
const f = vi.hoisted(() => ({
  listener: null as null | ((event: string, session: unknown) => void),
  currentSession: null as { access_token: string; user: { id: string } } | null,
  getProfile: vi.fn(),
  patchProfile: vi.fn(),
  toast: vi.fn(),
  subscribe: vi.fn(),
  initialize: vi.fn(),
  getSession: vi.fn(),
  getCurrentSession: vi.fn(),
  getAccessToken: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("@/lib/supabase-auth", () => ({
  supabaseAuth: {
    subscribe: f.subscribe,
    initialize: f.initialize,
    getSession: f.getSession,
    getCurrentSession: f.getCurrentSession,
    getAccessToken: f.getAccessToken,
    signOut: f.signOut,
    isConfigured: () => true,
  },
}));
vi.mock("@/lib/api-client", () => ({ api: { get: f.getProfile, request: f.patchProfile } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: f.toast }) }));
vi.mock("@/components/onboarding/OnboardingTour", () => ({ OnboardingTour: () => null }));

import { AuthProvider, useAuth } from "./AuthContext";

const aliceId = "00000000-0000-4000-8000-000000000001";
const bobId = "00000000-0000-4000-8000-000000000002";
function session(id: string, name: string, token: string) {
  return {
    access_token: token,
    refresh_token: "refresh-" + token,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id, email: name.toLowerCase() + "@example.test", user_metadata: { display_name: name } },
  };
}
function profile(id: string, displayName: string) {
  return { id, username: "user_" + displayName.toLowerCase(), displayName, bio: "", followerCount: 0, followingCount: 0, personalDetails: { birthday: "1990-01-01" } };
}

let logOut: ReturnType<typeof useAuth>["logOut"];
function Probe() {
  const value = useAuth();
  useEffect(() => { logOut = value.logOut; }, [value.logOut]);
  return <div>{value.user?.uid || "signed-out"}</div>;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("brain-drain-onboarded", "1");
  f.listener = null;
  f.currentSession = null;
  f.subscribe.mockImplementation((cb: (event: string, session: unknown) => void) => { f.listener = cb; return vi.fn(); });
  f.initialize.mockResolvedValue(null);
  f.getSession.mockImplementation(async () => f.currentSession);
  f.getCurrentSession.mockImplementation(() => f.currentSession);
  f.getAccessToken.mockImplementation(async (uid: string) => f.currentSession?.user.id === uid ? f.currentSession.access_token : null);
  f.getProfile.mockImplementation(async (_path: string, options: { headers?: Record<string, string> }) => {
    const token = options.headers?.Authorization;
    return { profile: token === "Bearer token-b" ? profile(bobId, "Bob") : profile(aliceId, "Alice") };
  });
  f.patchProfile.mockResolvedValue({ profile: profile(aliceId, "Alice") });
  f.signOut.mockResolvedValue(undefined);
});
afterEach(() => { vi.clearAllMocks(); f.listener = null; f.currentSession = null; });

async function mountWithCache() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => root.render(<QueryClientProvider client={client}><AuthProvider><Probe /></AuthProvider></QueryClientProvider>));
  await vi.waitFor(() => expect(f.listener).not.toBeNull());
  return { element, root, client };
}
function emit(sessionValue: ReturnType<typeof session> | null) {
  f.currentSession = sessionValue;
  f.listener?.(sessionValue ? "SIGNED_IN" : "SIGNED_OUT", sessionValue);
}

describe("AuthProvider query-cache purge (F7)", () => {
  it("clears cached queries when the user signs out", async () => {
    const { element, root, client } = await mountWithCache();
    try {
      await act(async () => { emit(session(aliceId, "Alice", "token-a")); await Promise.resolve(); });
      await vi.waitFor(() => expect(element.textContent).toContain(aliceId));
      client.setQueryData(["discover"], [{ id: "alice-only" }]);
      client.setQueryData(["user-search", "isaac"], [{ id: "alice-only" }]);
      expect(client.getQueryData(["discover"])).toBeDefined();

      await act(async () => { await logOut(); });
      expect(client.getQueryData(["discover"])).toBeUndefined();
      expect(client.getQueryData(["user-search", "isaac"])).toBeUndefined();
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("clears cached queries when the session switches to another account", async () => {
    const { element, root, client } = await mountWithCache();
    try {
      await act(async () => { emit(session(aliceId, "Alice", "token-a")); await Promise.resolve(); });
      await vi.waitFor(() => expect(element.textContent).toContain(aliceId));
      client.setQueryData(["discover"], [{ id: "alice-only" }]);

      await act(async () => { emit(session(bobId, "Bob", "token-b")); await Promise.resolve(); });
      await vi.waitFor(() => expect(element.textContent).toContain(bobId));
      expect(client.getQueryData(["discover"])).toBeUndefined();
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("does not throw when AuthProvider is mounted without a QueryClientProvider", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    try {
      await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
      await vi.waitFor(() => expect(f.listener).not.toBeNull());
      await act(async () => { emit(session(aliceId, "Alice", "token-a")); await Promise.resolve(); });
      await vi.waitFor(() => expect(element.textContent).toContain(aliceId));
      // No QueryClientProvider above it — the purge must be a no-op, not a throw.
      await act(async () => { await logOut(); });
      expect(f.signOut).toHaveBeenCalled();
      expect(element.textContent).toContain("Log in to MindSpool");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });
});
