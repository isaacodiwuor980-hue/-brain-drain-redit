/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  listener: null as null | ((user: unknown) => Promise<void>),
  auth: { currentUser: null as unknown },
  getProfile: vi.fn(),
  patchProfile: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/lib/firebase-auth", () => ({ auth: f.auth }));
vi.mock("firebase/auth", () => ({
  onAuthStateChanged: (_auth: unknown, cb: (user: unknown) => Promise<void>) => {
    f.listener = cb;
    return vi.fn();
  },
  signInWithPopup: vi.fn(),
  GoogleAuthProvider: class {},
  signOut: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  updateProfile: vi.fn(),
}));
vi.mock("@/lib/api-client", () => ({
  api: { get: f.getProfile, request: f.patchProfile },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: f.toast }) }));
vi.mock("@/components/onboarding/OnboardingTour", () => ({ OnboardingTour: () => null }));

import { AuthProvider, useAuth } from "./AuthContext";
import { idb } from "@/lib/db";

let update: ReturnType<typeof useAuth>["updateProfileData"];

function profile(id: string, displayName: string) {
  return {
    id: `supabase-${id}`,
    username: id.toLowerCase(),
    displayName,
    bio: "",
    followerCount: 0,
    followingCount: 0,
  };
}
function Probe() {
  const { user, profile: currentProfile, updateProfileData } = useAuth();
  useEffect(() => { update = updateProfileData; }, [updateProfileData]);
  return <div>{user?.uid}:{currentProfile?.displayName ?? "none"}</div>;
}

const alice = {
  uid: "alice", displayName: "Alice", email: null, photoURL: null,
  getIdToken: vi.fn(async () => "alice-token"),
};
const bob = {
  uid: "bob", displayName: "Bob", email: null, photoURL: null,
  getIdToken: vi.fn(async () => "bob-token"),
};

beforeEach(() => {
  f.listener = null;
  f.auth.currentUser = null;
  f.getProfile.mockImplementation(async (_path: string, options: { headers?: Record<string, string> }) => {
    const token = options.headers?.Authorization;
    return { profile: token === "Bearer bob-token" ? profile("bob", "Bob profile") : profile("alice", "Alice profile") };
  });
  f.patchProfile.mockImplementation(async (_path: string, options: { json?: Record<string, unknown> }) => ({
    profile: { ...profile("alice", "Alice profile"), ...options.json },
  }));
});
afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  f.listener = null;
  f.auth.currentUser = null;
});

async function mount(expectAuthListener = true) {
  localStorage.setItem("brain-drain-onboarded", "1");
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
  if (expectAuthListener) await vi.waitFor(() => expect(f.listener).not.toBeNull());
  return { element, root };
}

describe("Supabase profile state on Firebase authentication changes", () => {
  it("shows a persistent account-linking notice for a signed-in but unmapped Firebase user", async () => {
    f.getProfile.mockRejectedValueOnce(Object.assign(
      new Error("Identity mapping required"),
      { status: 401, body: { error: "Identity mapping required", code: "IDENTITY_MAPPING_REQUIRED" } },
    ));
    const { element, root } = await mount();
    try {
      f.auth.currentUser = alice;
      await act(async () => { await f.listener!(alice); });
      expect(element.textContent).toContain("alice:");
      expect(element.textContent).toContain("Secure account linking required");
      expect(element.textContent).toContain("Your Firebase sign-in succeeded");
      expect(element.textContent).toContain("Shared features that require that link remain unavailable");

      f.auth.currentUser = bob;
      await act(async () => { await f.listener!(bob); });
      expect(element.textContent).toContain("bob:Bob profile");
      expect(element.textContent).not.toContain("Secure account linking required");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("does not attach an earlier account profile after switching users", async () => {
    let resolveAlice!: (value: unknown) => void;
    f.getProfile.mockImplementation((_: string, options: { headers?: Record<string, string> }) => {
      if (options.headers?.Authorization === "Bearer alice-token") {
        return new Promise(resolve => { resolveAlice = resolve; });
      }
      return Promise.resolve({ profile: profile("bob", "Bob profile") });
    });
    const { element, root } = await mount();
    try {
      f.auth.currentUser = alice;
      let aliceLoad!: Promise<void>;
      await act(async () => { aliceLoad = f.listener!(alice); await Promise.resolve(); });
      await vi.waitFor(() => expect(resolveAlice).toBeDefined());

      f.auth.currentUser = bob;
      await act(async () => { await f.listener!(bob); });
      expect(element.textContent).toContain("bob:Bob profile");

      await act(async () => {
        resolveAlice({ profile: profile("alice", "Alice profile") });
        await aliceLoad;
      });
      expect(element.textContent).toContain("bob:Bob profile");
      expect(element.textContent).not.toContain("Alice profile");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("clears the previous profile immediately while the next profile is loading", async () => {
    let resolveBob!: (value: unknown) => void;
    f.getProfile.mockImplementation((_: string, options: { headers?: Record<string, string> }) => {
      if (options.headers?.Authorization === "Bearer bob-token") {
        return new Promise(resolve => { resolveBob = resolve; });
      }
      return Promise.resolve({ profile: profile("alice", "Alice profile") });
    });
    const { element, root } = await mount();
    try {
      f.auth.currentUser = alice;
      await act(async () => { await f.listener!(alice); });
      expect(element.textContent).toContain("alice:Alice profile");

      f.auth.currentUser = bob;
      let bobLoad!: Promise<void>;
      await act(async () => { bobLoad = f.listener!(bob); await Promise.resolve(); });
      await vi.waitFor(() => expect(resolveBob).toBeDefined());
      expect(element.textContent).toContain("bob:none");
      expect(element.textContent).not.toContain("Alice profile");

      await act(async () => {
        resolveBob({ profile: profile("bob", "Bob profile") });
        await bobLoad;
      });
      expect(element.textContent).toContain("bob:Bob profile");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("does not restore a profile after sign-out while its read is in flight", async () => {
    let finish!: (value: unknown) => void;
    f.getProfile.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { element, root } = await mount();
    try {
      f.auth.currentUser = alice;
      let pending!: Promise<void>;
      await act(async () => { pending = f.listener!(alice); await Promise.resolve(); });
      await vi.waitFor(() => expect(finish).toBeDefined());

      f.auth.currentUser = null;
      await act(async () => { await f.listener!(null); });
      await act(async () => {
        finish({ profile: profile("alice", "Alice profile") });
        await pending;
      });
      expect(element.textContent).not.toContain("Alice profile");
      expect(element.textContent).not.toContain("alice:");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("rejects a failed Supabase profile save instead of reporting success", async () => {
    f.patchProfile.mockRejectedValueOnce(new Error("write failed"));
    const { element, root } = await mount();
    try {
      f.auth.currentUser = alice;
      await act(async () => { await f.listener!(alice); });
      await act(async () => {
        await expect(update({ displayName: "New name" })).rejects.toThrow("write failed");
      });
      expect(element.textContent).toContain("alice:Alice profile");
      expect(f.patchProfile).toHaveBeenCalledWith("/api/me/profile", expect.objectContaining({
        method: "PATCH",
        json: { displayName: "New name" },
      }));
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("rejects a profile save if Firebase switches before the auth listener reports the change", async () => {
    let finish!: (value: unknown) => void;
    f.patchProfile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { element, root } = await mount();
    try {
      f.auth.currentUser = alice;
      await act(async () => { await f.listener!(alice); });
      let pending!: Promise<void>;
      await act(async () => {
        pending = update({ displayName: "Changed" });
        pending.catch(() => undefined);
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(finish).toBeDefined());

      // Simulate Firebase switching accounts before onAuthStateChanged runs.
      // The save must notice auth.currentUser directly, not rely only on the
      // listener's generation increment.
      f.auth.currentUser = bob;
      await act(async () => {
        finish({ profile: profile("alice", "Changed") });
        await expect(pending).rejects.toThrow("session changed");
      });
      expect(element.textContent).toContain("alice:Alice profile");
      expect(element.textContent).not.toContain("Changed");

      await act(async () => { await f.listener!(bob); });
      expect(element.textContent).toContain("bob:Bob profile");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("does not overwrite the next account after an uncertain profile save", async () => {
    let finish!: (value: unknown) => void;
    f.patchProfile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { element, root } = await mount();
    try {
      f.auth.currentUser = alice;
      await act(async () => { await f.listener!(alice); });
      let result!: Promise<void>;
      await act(async () => { result = update({ displayName: "Changed" }); result.catch(() => undefined); await Promise.resolve(); });
      await vi.waitFor(() => expect(finish).toBeDefined());

      f.auth.currentUser = bob;
      await act(async () => { await f.listener!(bob); });
      await act(async () => {
        finish({ profile: profile("alice", "Changed") });
        await expect(result).rejects.toThrow("session changed");
      });
      expect(element.textContent).toContain("bob:Bob profile");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("rejects guest profile changes when local storage cannot persist them", async () => {
    localStorage.setItem("brain-builder-guest", "guest-test");
    const read = vi.spyOn(idb, "get").mockResolvedValue(undefined);
    const write = vi.spyOn(idb, "putStrict").mockRejectedValue(new DOMException("Storage blocked", "SecurityError"));
    const { element, root } = await mount(false);
    try {
      await vi.waitFor(() => expect(element.textContent).toContain("guest-test:Guest Builder"));
      await act(async () => {
        await expect(update({ displayName: "Changed" })).rejects.toThrow("Storage blocked");
      });
      expect(element.textContent).toContain("guest-test:Guest Builder");
    } finally {
      await act(async () => root.unmount());
      element.remove();
      read.mockRestore();
      write.mockRestore();
    }
  });
});
