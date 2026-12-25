/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  listener: null as null | ((event: string, session: unknown) => void),
  tourProps: null as null | { onFinish: () => void; onTrySample: () => Promise<void> },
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
vi.mock("@/components/onboarding/OnboardingTour", () => ({
  OnboardingTour: (props: { onFinish: () => void; onTrySample: () => Promise<void> }) => {
    m.tourProps = props;
    return <div>first-run tour</div>;
  },
}));
vi.mock("./SignInScreen", () => ({ SignInScreen: () => <div>sign-in destination</div> }));
vi.mock("./SignupWizard", () => ({ SignupWizard: () => <div>signup destination</div> }));

import { AuthProvider } from "./AuthContext";

let root: ReturnType<typeof createRoot> | null = null;
let element: HTMLDivElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
  m.listener = null;
  m.tourProps = null;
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

async function mountTour() {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(<AuthProvider><div>authenticated child</div></AuthProvider>));
  await act(async () => { m.listener?.("SIGNED_OUT", null); });
  await vi.waitFor(() => expect(m.tourProps).not.toBeNull());
}

describe("first-run onboarding destinations", () => {
  it("finishes to sign-in without silently creating a guest", async () => {
    await mountTour();
    await act(async () => { m.tourProps!.onFinish(); });
    await vi.waitFor(() => expect(element!.textContent).toContain("sign-in destination"));
    expect(localStorage.getItem("brain-drain-onboarded")).toBe("1");
    expect(localStorage.getItem("brain-builder-guest")).toBeNull();
    expect(m.putStrict).not.toHaveBeenCalled();
  });

  it("creates a guest and opens the sample workspace for Try a sample", async () => {
    await mountTour();
    await act(async () => { await m.tourProps!.onTrySample(); });
    await vi.waitFor(() => expect(element!.textContent).toContain("authenticated child"));
    expect(localStorage.getItem("brain-builder-guest")?.startsWith("guest-")).toBe(true);
    expect(window.location.pathname).toBe("/library");
    expect(window.location.search).toBe("?sample=1");
    expect(m.putStrict).toHaveBeenCalledWith("profile", expect.objectContaining({
      id: expect.stringMatching(/^guest-/),
      localOwnerId: expect.stringMatching(/^guest-/),
    }));
  });
});
