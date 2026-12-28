/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  listener: null as null | ((event: string, session: unknown) => void),
  signInProps: null as null | { onBackToFeed?: () => void; onContinueAsGuest: () => Promise<void> },
  initialize: vi.fn(),
  subscribe: vi.fn(),
  getSession: vi.fn(),
  getCurrentSession: vi.fn(),
  clearLocalSession: vi.fn(),
  getAccessToken: vi.fn(),
  signOut: vi.fn(),
  getStrict: vi.fn(),
  putStrict: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/lib/supabase-auth", () => ({
  supabaseAuth: {
    initialize: m.initialize,
    subscribe: m.subscribe,
    getSession: m.getSession,
    getCurrentSession: m.getCurrentSession,
    clearLocalSession: m.clearLocalSession,
    getAccessToken: m.getAccessToken,
    signOut: m.signOut,
    isConfigured: () => true,
  },
}));
vi.mock("@/lib/api-client", () => ({ api: { get: vi.fn(), request: vi.fn() } }));
vi.mock("@/lib/db", () => ({ idb: { getStrict: m.getStrict, putStrict: m.putStrict } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock("./SignInScreen", () => ({
  SignInScreen: (props: { onBackToFeed?: () => void; onContinueAsGuest: () => Promise<void> }) => {
    m.signInProps = props;
    return <div>sign-in destination</div>;
  },
}));
vi.mock("./SignupWizard", () => ({
  SignupWizard: ({ onCancel }: { onCancel: () => void }) => (
    <div>
      <span>signup destination</span>
      <button type="button" onClick={onCancel}>cancel signup</button>
    </div>
  ),
}));

import { AuthProvider, useAuth } from "./AuthContext";

let root: ReturnType<typeof createRoot> | null = null;
let element: HTMLDivElement | null = null;
let authControls: ReturnType<typeof useAuth> | null = null;

function Probe() {
  const value = useAuth();
  useEffect(() => {
    authControls = value;
  }, [value]);
  return (
    <div>
      authenticated child:{value.user?.uid ?? "none"}:{String(value.isGuest)}
    </div>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
  m.listener = null;
  m.signInProps = null;
  authControls = null;
  m.initialize.mockResolvedValue(null);
  m.subscribe.mockImplementation((callback: (event: string, session: unknown) => void) => {
    m.listener = callback;
    return vi.fn();
  });
  m.getSession.mockResolvedValue(null);
  m.getCurrentSession.mockReturnValue(null);
  m.getAccessToken.mockResolvedValue(null);
  m.signOut.mockResolvedValue(undefined);
  m.getStrict.mockResolvedValue(undefined);
  m.putStrict.mockResolvedValue(undefined);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  element?.remove();
  element = null;
  window.history.replaceState({}, "", "/");
});

async function mountApp() {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(<AuthProvider><Probe /></AuthProvider>));
  await act(async () => { m.listener?.("SIGNED_OUT", null); });
}

describe("direct-to-feed entry and in-app sign-in", () => {
  it("lands first-time visitors directly in the app as a local guest", async () => {
    await mountApp();
    await vi.waitFor(() => expect(element!.textContent).toContain("authenticated child:guest-"));
    expect(element!.textContent).toContain(":true");
    expect(element!.textContent).not.toContain("sign-in destination");
    expect(localStorage.getItem("brain-drain-onboarded")).toBe("1");
    const guestId = localStorage.getItem("brain-builder-guest");
    expect(guestId?.startsWith("guest-")).toBe(true);
    expect(m.putStrict).toHaveBeenCalledWith("profile", expect.objectContaining({
      id: guestId,
      localOwnerId: guestId,
    }));
  });

  it("opens sign-in or sign-up on demand without dropping the guest session, and logOut returns to sign-in", async () => {
    await mountApp();
    await vi.waitFor(() => expect(authControls?.user?.uid).toMatch(/^guest-/));
    const guestId = authControls!.user!.uid;

    await act(async () => { authControls!.openSignIn(); });
    await vi.waitFor(() => expect(element!.textContent).toContain("sign-in destination"));
    expect(m.signInProps?.onBackToFeed).toBeDefined();

    await act(async () => { m.signInProps!.onBackToFeed!(); });
    await vi.waitFor(() => expect(element!.textContent).toContain(`authenticated child:${guestId}:true`));

    await act(async () => { authControls!.openSignUp(); });
    await vi.waitFor(() => expect(element!.textContent).toContain("signup destination"));
    const cancelBtn = element!.querySelector("button");
    await act(async () => { cancelBtn?.click(); });
    await vi.waitFor(() => expect(element!.textContent).toContain(`authenticated child:${guestId}:true`));

    await act(async () => { await authControls!.logOut(); });
    await vi.waitFor(() => expect(element!.textContent).toContain("sign-in destination"));
    expect(localStorage.getItem("brain-builder-guest")).toBeNull();
  });
});
