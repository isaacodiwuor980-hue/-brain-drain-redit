/** @vitest-environment happy-dom */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ setLocation: vi.fn() }));
vi.mock("wouter", () => ({ useLocation: () => ["/library", m.setLocation] }));

import { AppNavigationContext } from "./navigation-context";
import { useAppNavigation } from "./navigation-context";

let root: ReturnType<typeof createRoot> | null = null;
let element: HTMLDivElement | null = null;
let navigate: ReturnType<typeof useAppNavigation>;

function Probe() {
  const value = useAppNavigation();
  useEffect(() => { navigate = value; }, [value]);
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  element?.remove();
  element = null;
});

describe("AppShell navigation context", () => {
  it("uses the shell gate and preserves cancellation", async () => {
    const gated = vi.fn(() => false);
    await act(async () => root!.render(<AppNavigationContext.Provider value={gated}><Probe /></AppNavigationContext.Provider>));
    expect(navigate("/library?brainId=one")).toBe(false);
    expect(gated).toHaveBeenCalledWith("/library?brainId=one");
    expect(m.setLocation).not.toHaveBeenCalled();
  });

  it("falls back to wouter outside the shell", async () => {
    await act(async () => root!.render(<Probe />));
    expect(navigate("/library?create=brain")).toBe(true);
    expect(m.setLocation).toHaveBeenCalledWith("/library?create=brain");
  });
});
