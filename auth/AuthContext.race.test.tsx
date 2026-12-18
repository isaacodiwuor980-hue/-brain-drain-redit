/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
let update: ReturnType<typeof useAuth>["updateProfileData"];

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
  return { id, username: "user_" + displayName.toLowerCase(), displayName, bio: "", followerCount: 0, followingCount: 0 };
}
function Probe() {
  const value = useAuth();
  useEffect(() => { update = value.updateProfileData; }, [value.updateProfileData]);
  return <div>{value.user?.uid || "signed-out"}:{value.profile?.displayName || "no-profile"}</div>;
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
    return { profile: token === "Bearer token-b" ? profile(bobId, "Bob profile") : profile(aliceId, "Alice profile") };
  });
  f.patchProfile.mockResolvedValue({ profile: profile(aliceId, "Alice profile") });
});
afterEach(() => {
  vi.clearAllMocks();
  f.listener = null;
  f.currentSession = null;
});

async function mount() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
  await vi.waitFor(() => expect(f.listener).not.toBeNull());
  return { element, root };
}
function emit(sessionValue: ReturnType<typeof session> | null) {
  f.currentSession = sessionValue;
  f.listener?.(sessionValue ? "SIGNED_IN" : "SIGNED_OUT", sessionValue);
}

describe("Supabase Auth session state and profile isolation", () => {
  it("loads a profile for the canonical Supabase UUID", async () => {
    const { element, root } = await mount();
    try {
      await act(async () => { emit(session(aliceId, "Alice", "token-a")); await Promise.resolve(); });
      await vi.waitFor(() => expect(element.textContent).toContain(aliceId + ":Alice profile"));
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("does not attach an earlier account profile after switching users", async () => {
    let resolveAlice!: (value: unknown) => void;
    f.getProfile.mockImplementation((_: string, options: { headers?: Record<string, string> }) => {
      if (options.headers?.Authorization === "Bearer token-a") return new Promise(resolve => { resolveAlice = resolve; });
      return Promise.resolve({ profile: profile(bobId, "Bob profile") });
    });
    const { element, root } = await mount();
    try {
      await act(async () => { emit(session(aliceId, "Alice", "token-a")); await Promise.resolve(); });
      await vi.waitFor(() => expect(resolveAlice).toBeDefined());
      await act(async () => { emit(session(bobId, "Bob", "token-b")); await Promise.resolve(); });
      await vi.waitFor(() => expect(element.textContent).toContain(bobId + ":Bob profile"));
      await act(async () => { resolveAlice({ profile: profile(aliceId, "Alice profile") }); await Promise.resolve(); });
      expect(element.textContent).toContain(bobId + ":Bob profile");
      expect(element.textContent).not.toContain("Alice profile");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("keeps the pending sign-up stash when the deferred profile PATCH fails, and clears it on success", async () => {
    const stash = {
      email: "alice@example.test",
      displayName: "Alice Wizard",
      fields: { birthday: "2005-05-05", gender: "Female", genderVisibility: "only_me" as const },
      stashedAt: Date.now(),
    };
    localStorage.setItem("mindspool-pending-signup", JSON.stringify(stash));

    // First sign-in: the PATCH fails. The stash must survive so a later
    // sign-in can retry instead of silently losing the wizard's answers.
    f.patchProfile.mockRejectedValueOnce(new Error("network down"));
    const { root } = await mount();
    try {
      await act(async () => { emit(session(aliceId, "Alice", "token-a")); await Promise.resolve(); });
      await vi.waitFor(() => expect(f.patchProfile).toHaveBeenCalledTimes(1));
      expect(localStorage.getItem("mindspool-pending-signup")).not.toBeNull();
      expect(f.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Some details were not saved" }),
      );

      // Second sign-in: the PATCH succeeds and the stash is dropped.
      f.patchProfile.mockResolvedValueOnce({ profile: profile(aliceId, "Alice profile") });
      await act(async () => { emit(null); await Promise.resolve(); });
      await act(async () => { emit(session(aliceId, "Alice", "token-a")); await Promise.resolve(); });
      await vi.waitFor(() => expect(f.patchProfile).toHaveBeenCalledTimes(2));
      expect(localStorage.getItem("mindspool-pending-signup")).toBeNull();
      // The deferred write fills only what's missing and carries the canonical
      // visibility.gender key rather than the legacy duplicate.
      const body = f.patchProfile.mock.calls[1][1].json as {
        personalDetails: { birthday?: string; visibility?: Record<string, string>; genderVisibility?: string };
      };
      expect(body.personalDetails.birthday).toBe("2005-05-05");
      expect(body.personalDetails.visibility).toEqual({ gender: "only_me" });
      expect(body.personalDetails.genderVisibility).toBeUndefined();
    } finally {
      await act(async () => root.unmount());
      localStorage.removeItem("mindspool-pending-signup");
    }
  });

  it("rejects a profile save when the Supabase account changes before the write returns", async () => {
    let finish!: (value: unknown) => void;
    f.patchProfile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { element, root } = await mount();
    try {
      const alice = session(aliceId, "Alice", "token-a");
      await act(async () => { emit(alice); await Promise.resolve(); });
      await vi.waitFor(() => expect(element.textContent).toContain(aliceId + ":Alice profile"));
      let pending!: Promise<void>;
      await act(async () => { pending = update({ displayName: "Changed" }); pending.catch(() => undefined); await Promise.resolve(); });
      await vi.waitFor(() => expect(finish).toBeDefined());
      await act(async () => { emit(session(bobId, "Bob", "token-b")); await Promise.resolve(); });
      await vi.waitFor(() => expect(element.textContent).toContain(bobId));
      await act(async () => { finish({ profile: profile(aliceId, "Changed") }); await expect(pending).rejects.toThrow("session changed"); });
      expect(element.textContent).toContain(bobId + ":Bob profile");
      expect(element.textContent).not.toContain("Changed");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });
});
