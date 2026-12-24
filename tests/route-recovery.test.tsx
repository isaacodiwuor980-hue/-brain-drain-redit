/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  toast: vi.fn(),
  setLocation: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("wouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("wouter")>();
  return { ...actual, useLocation: () => ["/", mock.setLocation] };
});
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock("@/lib/error-monitor", () => ({ reportError: mock.reportError }));
vi.mock("@/lib/sw-cleanup", () => ({ unregisterStaleServiceWorkers: vi.fn() }));
vi.mock("@/components/layout/AppShell", () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/auth/AuthContext", () => ({ AuthProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/lib/analytics", () => ({ setQueryClientRef: vi.fn() }));
vi.mock("@/hooks/use-analytics", () => ({ useRouteAnalytics: vi.fn(), useSessionAnalytics: vi.fn() }));
vi.mock("@/hooks/use-shortcuts", () => ({ useShortcuts: () => ({ paletteOpen: false, setPaletteOpen: vi.fn() }) }));
vi.mock("@/hooks/use-mission-reminders", () => ({ useMissionReminders: vi.fn() }));
vi.mock("../ReportBugModal", () => ({
  ReportBugModal: ({ isOpen, defaultError }: { isOpen?: boolean; defaultError?: string }) =>
    isOpen ? <div data-testid="bug-report-modal">{defaultError}</div> : null,
}));

import { GlobalBugModalManager, RouteErrorBoundary } from "../App";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let shouldThrow = true;

function RouteBomb() {
  if (shouldThrow) throw new Error("repeated route failure");
  return <div>Recovered route</div>;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  shouldThrow = true;
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("route error recovery", () => {
  it("navigates home and opens the already-mounted bug modal on a repeated error", async () => {
    await act(async () => {
      root.render(<>
        <RouteErrorBoundary><RouteBomb /></RouteErrorBoundary>
        <GlobalBugModalManager />
      </>);
    });
    expect(container.textContent).toContain("This screen hit a snag");

    mock.setLocation.mockImplementation(() => { shouldThrow = false; });
    const retry = [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again");
    expect(retry).toBeDefined();
    await act(async () => retry?.click());

    expect(mock.setLocation).toHaveBeenCalledWith("/");
    expect(container.querySelector('[data-testid="bug-report-modal"]')?.textContent).toContain("repeated route failure");
    expect(localStorage.getItem("brain_builder_open_bug_modal")).toBeNull();
  });
});
