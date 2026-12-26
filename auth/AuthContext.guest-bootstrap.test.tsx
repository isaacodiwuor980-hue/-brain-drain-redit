/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  listener: null as null | ((event: string, session: unknown) => void),
  currentSession: null as {
    access_token: string;
    refresh_token: string;
    token_type: string;
    expires_in: number;
    expires_at: number;
    user: { id: string; email: string; user_metadata: Record<string, string> };
  } | null,
  subscribe: vi.fn(),
  initialize: vi.fn(),
  getCurrentSession: vi.fn(),
  clearLocalSession: vi.fn(),
  signInGoogle: vi.fn(),
  signUpPassword: vi.fn(),
  getLocalProfile: vi.fn(),
  putLocalProfile: vi.fn(),
  toast: vi.fn(),
}));

// No real network calls to the breach service from tests.
vi.mock("@/lib/leaked-password", () => ({ assertPasswordNotLeaked: vi.fn(async () => {}) }));
vi.mock("@/lib/supabase-auth", () => ({
  supabaseAuth: {
    subscribe: f.subscribe,
    initialize: f.initialize,
    getCurrentSession: f.getCurrentSession,
    clearLocalSession: f.clearLocalSession,
    signInWithGoogle: f.signInGoogle,
    signUpWithPassword: f.signUpPassword,
    isConfigured: () => true,
    signOut: vi.fn(),
  },
}));
vi.mock("@/lib/db", () => ({
  idb: {
    getStrict: f.getLocalProfile,
    putStrict: f.putLocalProfile,
  },
}));
vi.mock("@/lib/api-client", () => ({ api: { get: vi.fn().mockResolvedValue({ profile: null }), request: vi.fn() } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: f.toast }) }));
vi.mock("@/components/onboarding/OnboardingTour", () => ({ OnboardingTour: () => null }));

import { AuthProvider, useAuth } from "./AuthContext";

function makeSession(id: string, displayName: string, token: string) {
  return {
    access_token: token,
    refresh_token: "refresh-" + token,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id,
      email: displayName.toLowerCase() + "@example.test",
      user_metadata: { display_name: displayName },
    },
  };
}

const aliceId = "00000000-0000-4000-8000-000000000001";
function Probe() {
  const { user, signIn, signUpWithEmail } = useAuth();
  return (
    <div>
      <div data-testid="active-user">{user?.uid ?? "signed-out"}</div>
      <button type="button" onClick={() => void signIn()}>Sign in with Google</button>
      <button type="button" onClick={() => void signUpWithEmail("alice@example.test", "Password1!", "Alice")}>Sign up with email</button>
    </div>
  );
}

async function mount() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
  await vi.waitFor(() => expect(f.listener).not.toBeNull());
  return { element, root };
}

function emit(event: string, value: ReturnType<typeof makeSession> | null) {
  f.currentSession = value;
  f.listener?.(event, value);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  localStorage.setItem("brain-drain-onboarded", "1");
  f.listener = null;
  f.currentSession = null;
  f.subscribe.mockImplementation((listener: (event: string, session: unknown) => void) => {
    f.listener = listener;
    return vi.fn();
  });
  f.initialize.mockResolvedValue(null);
  f.getCurrentSession.mockImplementation(() => f.currentSession);
  // Match the real clearLocalSession contract: remove only this browser's
  // in-memory cached session. It does not call the remote global logout API.
  f.clearLocalSession.mockImplementation(() => {
    f.currentSession = null;
  });
  f.signInGoogle.mockResolvedValue(undefined);
  f.signUpPassword.mockResolvedValue(makeSession(aliceId, "Alice", "alice-token"));
  f.getLocalProfile.mockResolvedValue(null);
  f.putLocalProfile.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  f.listener = null;
  f.currentSession = null;
});

describe("guest bootstrap and Supabase identity isolation", () => {
  it("lets a new visitor continue as guest while Supabase initialization is pending", async () => {
    let finishInitialization!: () => void;
    f.initialize.mockImplementationOnce(() => new Promise((resolve) => {
      finishInitialization = () => resolve(null);
    }));

    const { element, root } = await mount();
    try {
      expect(element.textContent).toContain("Checking your saved session");
      const guestButton = [...element.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Continue as Guest"));
      expect(guestButton).toBeTruthy();

      await act(async () => {
        guestButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(element.querySelector('[data-testid="active-user"]')?.textContent).toMatch(/^guest-/));
      const selectedGuest = element.querySelector('[data-testid="active-user"]')?.textContent;

      expect(localStorage.getItem("brain-builder-guest")).toBe(selectedGuest);
      expect(f.clearLocalSession).toHaveBeenCalledTimes(1);

      await act(async () => {
        emit("SIGNED_IN", makeSession(aliceId, "Alice", "alice-token"));
        finishInitialization();
        await Promise.resolve();
      });

      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe(selectedGuest);
      expect(element.textContent).not.toContain(aliceId);
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("restores an existing guest immediately while a slow Auth check is still pending", async () => {
    let finishInitialization!: () => void;
    f.initialize.mockImplementationOnce(() => new Promise((resolve) => {
      finishInitialization = () => resolve(null);
    }));
    localStorage.setItem("brain-builder-guest", "guest-returning");

    const { element, root } = await mount();
    try {
      await vi.waitFor(() =>
        expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe("guest-returning"),
      );
      await vi.waitFor(() =>
        expect(f.getLocalProfile).toHaveBeenCalledWith("profile", "guest-returning"),
      );

      await act(async () => {
        emit("SIGNED_IN", makeSession(aliceId, "Alice", "alice-token"));
        finishInitialization();
        await Promise.resolve();
      });

      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe("guest-returning");
      expect(f.clearLocalSession).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("preserves a guest identity when Google sign-in fails before creating a session", async () => {
    localStorage.setItem("brain-builder-guest", "guest-recoverable");
    f.signInGoogle.mockRejectedValueOnce(new Error("OAuth popup was blocked"));

    const { element, root } = await mount();
    try {
      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe("guest-recoverable");

      const signInButton = [...element.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Sign in with Google"));
      expect(signInButton).toBeTruthy();
      await act(async () => {
        signInButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(f.signInGoogle).toHaveBeenCalledTimes(1));

      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe("guest-recoverable");
      expect(localStorage.getItem("brain-builder-guest")).toBe("guest-recoverable");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("preserves guest data when email sign-up requires confirmation and returns no session", async () => {
    localStorage.setItem("brain-builder-guest", "guest-pending-signup");
    f.signUpPassword.mockResolvedValueOnce(null);

    const { element, root } = await mount();
    try {
      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe("guest-pending-signup");
      const signUpButton = [...element.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Sign up with email"));
      expect(signUpButton).toBeTruthy();

      await act(async () => {
        signUpButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(f.signUpPassword).toHaveBeenCalledTimes(1));

      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe("guest-pending-signup");
      expect(localStorage.getItem("brain-builder-guest")).toBe("guest-pending-signup");
      expect(f.clearLocalSession).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("keeps a validated stored Supabase session when the user does not choose guest", async () => {
    const alice = makeSession(aliceId, "Alice", "alice-token");
    f.currentSession = alice;
    let finishInitialization!: () => void;
    f.initialize.mockImplementationOnce(() => new Promise((resolve) => {
      finishInitialization = () => resolve(alice);
    }));

    const { element, root } = await mount();
    try {
      expect(element.textContent).toContain("Checking your saved session");
      await act(async () => {
        emit("SIGNED_IN", alice);
        finishInitialization();
        await Promise.resolve();
      });
      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe(aliceId);
      expect(f.clearLocalSession).not.toHaveBeenCalled();
      expect(localStorage.getItem("brain-builder-guest")).toBeNull();
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("does not offer guest continuation while an OAuth callback is being processed", async () => {
    window.history.replaceState({}, "", "/?code=oauth-callback-code");
    let finishInitialization!: () => void;
    f.initialize.mockImplementationOnce(() => new Promise((resolve) => {
      finishInitialization = () => resolve(null);
    }));

    const { element, root } = await mount();
    try {
      expect(element.textContent).toContain("Checking your saved session");
      const guestButton = [...element.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Continue as Guest"));
      expect(guestButton).toBeUndefined();

      await act(async () => {
        emit("SIGNED_IN", makeSession(aliceId, "Alice", "alice-token"));
        finishInitialization();
        await Promise.resolve();
      });
      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe(aliceId);
      expect(f.clearLocalSession).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("lets a returning user explicitly choose local guest while session validation is pending", async () => {
    let finishInitialization!: () => void;
    const alice = makeSession(aliceId, "Alice", "alice-token");
    f.currentSession = alice;
    f.getCurrentSession.mockImplementation(() => f.currentSession);
    f.initialize.mockImplementationOnce(() => new Promise((resolve) => {
      finishInitialization = () => resolve(alice);
    }));

    const { element, root } = await mount();
    try {
      expect(element.textContent).toContain("Checking your saved session");
      const guestButton = [...element.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Continue as Guest"));
      expect(guestButton).toBeTruthy();

      await act(async () => {
        guestButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      await vi.waitFor(() =>
        expect(element.querySelector('[data-testid="active-user"]')?.textContent).toMatch(/^guest-/),
      );
      const selectedGuest = element.querySelector('[data-testid="active-user"]')?.textContent;
      expect(f.clearLocalSession).toHaveBeenCalledTimes(1);
      expect(f.currentSession).toBeNull();

      // A stale Auth response/event cannot replace the explicit local guest.
      await act(async () => {
        emit("SIGNED_IN", alice);
        finishInitialization();
        await Promise.resolve();
      });
      expect(element.querySelector('[data-testid="active-user"]')?.textContent).toBe(selectedGuest);
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });
});
