/** @vitest-environment happy-dom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "../lib/theme";
import { ADMIN_CONFIRM_PHRASE } from "../lib/admin-gate";
import { AppShell } from "../layout/AppShell";
import { MobileNavDrawer } from "../layout/MobileNavDrawer";
import { SettingsPage } from "../pages/SettingsPage";

const mocks = vi.hoisted(() => ({
  location: "/settings",
  setLocation: vi.fn(),
  updateProfileData: vi.fn().mockResolvedValue(undefined),
  refreshLocalData: vi.fn().mockResolvedValue({ posts: 1 }),
  toast: vi.fn(),
  logOut: vi.fn(),
  user: { id: "u1", uid: "u1", displayName: "Alice", email: "alice@example.com", photoURL: null },
  profile: {
    id: "u1",
    username: "@alice",
    displayName: "Alice",
    bio: "Original bio",
    followerCount: 0,
    followingCount: 0,
    isDiscoverable: true,
    mutualMatchOptIn: false,
  },
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: mocks.user,
    profile: mocks.profile,
    isGuest: false,
    loading: false,
    logOut: mocks.logOut,
    updateProfileData: mocks.updateProfileData,
  }),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock("wouter", () => ({
  useLocation: () => [mocks.location, mocks.setLocation],
  Link: ({
    href,
    children,
    onClick,
    className,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    onClick?: (e: React.MouseEvent) => void;
    className?: string;
    [key: string]: unknown;
  }) => (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        e.preventDefault();
        onClick?.(e);
      }}
      {...rest}
    >
      {children}
    </a>
  ),
}));

vi.mock("@/hooks/use-online-status", () => ({
  useOnlineStatus: () => "online",
}));

vi.mock("@/hooks/use-sync-queue", () => ({
  useSyncQueue: () => ({ isSyncing: false, pendingCount: 0, deadLetterCount: 0, storageUnavailable: false }),
}));

vi.mock("@/hooks/use-device-brains", () => ({
  useDeviceBrains: () => ({ brains: [] }),
}));

vi.mock("@/lib/db", () => ({
  idb: {
    getStrict: vi.fn().mockResolvedValue(undefined),
    putStrict: vi.fn().mockResolvedValue(undefined),
    clearOwnedLocalData: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock("@/lib/data-maintenance", () => ({
  refreshLocalData: mocks.refreshLocalData,
}));

vi.mock("@/lib/local-analytics-control", () => ({
  LOCAL_ANALYTICS_CHANGE: "bd:analytics-change",
  clearLocalAnalytics: vi.fn().mockResolvedValue(undefined),
  getLocalAnalyticsControl: vi.fn().mockResolvedValue(false),
  setLocalAnalyticsEnabled: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/feed/PeopleYouMayKnow", () => ({ PeopleYouMayKnow: () => null }));
vi.mock("@/feed/FindFriendsFromContacts", () => ({ FindFriendsFromContacts: () => null }));
vi.mock("@/feed/FindFriendsFromGmail", () => ({ FindFriendsFromGmail: () => null }));
vi.mock("@/feed/FollowingList", () => ({ FollowingList: () => null }));

vi.mock("@/components/ui/diagnostics-card", () => ({
  DiagnosticsCard: () => null,
}));

vi.mock("@/components/ConnectionLoader", () => ({
  ConnectionLoader: () => null,
}));

vi.mock("@/components/SyncAttentionNotice", () => ({
  SyncAttentionNotice: () => null,
}));

vi.mock("@/components/layout/unsaved-changes-dialog", () => ({
  UnsavedChangesDialog: ({ open }: { open: boolean }) =>
    open ? <div role="alertdialog">Unsaved changes</div> : null,
}));

vi.mock("@/hooks/use-offline-sync", () => ({
  useOfflineSync: () => ({ pendingCount: 0, deadLetterCount: 0, isSyncing: false, storageUnavailable: false }),
}));

vi.mock("@/components/ui/connection-loader", () => ({
  ConnectionLoader: () => null,
}));

vi.mock("framer-motion", async () => {
  const actual = await vi.importActual<typeof import("framer-motion")>("framer-motion");
  return {
    ...actual,
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: new Proxy({}, {
      get: (_target, tag: string) => {
        const Component = ({
          children,
          initial: _initial,
          animate: _animate,
          exit: _exit,
          transition: _transition,
          variants: _variants,
          whileHover: _whileHover,
          whileTap: _whileTap,
          layout: _layout,
          ...rest
        }: Record<string, unknown>) => createElement(tag, rest, children as React.ReactNode);
        return Component;
      },
    }),
  };
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

function setControlledValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.location = "/settings";
  window.__isAppDirty = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  window.__isAppDirty = false;
  await act(async () => root.unmount());
  client.clear();
  container.remove();
});

describe("Settings & Navigation Shell regression fixes", () => {
  it("SettingsPage starts on Account active, includes Developer nav, labels Push Notifications, shows collapsed Advanced hint, and normalizes Display Name on save", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <ThemeProvider>
            <SettingsPage />
          </ThemeProvider>
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(() => {
      const displayNameInput = container.querySelector("#display-name") as HTMLInputElement | null;
      expect(displayNameInput?.value).toBe("Alice");
    });

    const navButtons = Array.from(container.querySelectorAll("aside button"));
    const accountBtn = navButtons.find((b) => b.textContent?.includes("Account"));
    const appearanceBtn = navButtons.find((b) => b.textContent?.includes("Appearance"));
    const developerBtn = navButtons.find((b) => b.textContent?.includes("Diagnostics"));
    expect(accountBtn?.className).toContain("bg-secondary");
    expect(appearanceBtn?.className).not.toContain("bg-secondary");
    expect(developerBtn).toBeDefined();
    expect(navButtons.filter((b) => /developer & diagnostics/i.test(b.textContent ?? ""))).toHaveLength(0);
    const devSectionButtons = Array.from(container.querySelectorAll("button")).filter((b) =>
      /developer & diagnostics/i.test(b.textContent ?? ""),
    );
    expect(devSectionButtons).toHaveLength(1);

    // Collapsed Advanced preview copy should appear.
    expect(container.textContent).toContain("Export account-owned local data, refresh local stores");

    // Expand Privacy & check Push Notifications switch accessible label.
    const privacyToggle = container.querySelector('#privacy button[aria-expanded]') as HTMLButtonElement;
    await act(async () => {
      privacyToggle.click();
    });
    expect(container.querySelector('[aria-label="Push Notifications"]')).not.toBeNull();

    // Clearing Display Name and saving normalizes to "Builder" and clears dirty state.
    const displayNameInput = container.querySelector("#display-name") as HTMLInputElement;
    await act(async () => {
      setControlledValue(displayNameInput, "   ");
    });
    expect(window.__isAppDirty).toBe(true);

    const saveBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Save Settings"),
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.updateProfileData).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: "Builder" }),
    );
    expect(displayNameInput.value).toBe("Builder");
    expect(window.__isAppDirty).toBe(false);

    // Dirty the form again and verify Refresh Local Data clears __isAppDirty before reload.
    await act(async () => {
      setControlledValue(displayNameInput, "Unsaved Edit");
    });
    expect(window.__isAppDirty).toBe(true);

    const advancedToggle = container.querySelector('#advanced button[aria-expanded]') as HTMLButtonElement;
    await act(async () => {
      advancedToggle.click();
    });
    const refreshBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Refresh Local Data"),
    ) as HTMLButtonElement;
    await act(async () => {
      refreshBtn.click();
    });

    const reloadSpy = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, "location", {
      value: { ...originalLocation, reload: reloadSpy },
      configurable: true,
    });

    try {
      const phraseInput = document.body.querySelector("#admin-phrase") as HTMLInputElement;
      expect(phraseInput).not.toBeNull();
      await act(async () => {
        setControlledValue(phraseInput, ADMIN_CONFIRM_PHRASE);
      });
      const confirmRefreshBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Refresh data & reload"),
      ) as HTMLButtonElement;
      expect(confirmRefreshBtn).toBeDefined();
      expect(confirmRefreshBtn.disabled).toBe(false);
      await act(async () => {
        confirmRefreshBtn.click();
        await new Promise((r) => setTimeout(r, 700));
      });
      expect(mocks.refreshLocalData).toHaveBeenCalledWith("u1");
      expect(window.__isAppDirty).toBe(false);
      expect(reloadSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "location", {
        value: originalLocation,
        configurable: true,
      });
    }
  });

  it("AppShell allows clicking the active Settings link while dirty without triggering Unsaved Changes, and adds type=button to Back to Top", async () => {
    window.__isAppDirty = true;

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <ThemeProvider>
            <AppShell>
              <div>Settings body</div>
            </AppShell>
          </ThemeProvider>
        </QueryClientProvider>,
      );
    });

    const settingsLink = container.querySelector('nav[aria-label="Account"] a[href="/settings"]') as HTMLAnchorElement;
    expect(settingsLink).not.toBeNull();

    await act(async () => {
      settingsLink.click();
    });
    expect(document.body.textContent).not.toContain("Unsaved changes");

    // Clicking a different route DOES open the confirmation dialog.
    const homeLink = container.querySelector('nav[aria-label="Primary"] a[href="/"]') as HTMLAnchorElement;
    await act(async () => {
      homeLink.click();
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Unsaved");
    });

    // Trigger scroll > 400 to render Back to Top and verify type="button".
    Object.defineProperty(window, "scrollY", { value: 500, configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      await new Promise((r) => setTimeout(r, 25));
    });
    const backToTop = container.querySelector('button[aria-label="Scroll back to top"]') as HTMLButtonElement | null;
    expect(backToTop).not.toBeNull();
    expect(backToTop?.type).toBe("button");
  });

  it("MobileNavDrawer does not yank focus away from an open alertdialog on close", async () => {
    const triggerBtn = document.createElement("button");
    triggerBtn.textContent = "More";
    document.body.append(triggerBtn);
    triggerBtn.focus();

    const alertDialog = document.createElement("div");
    alertDialog.setAttribute("role", "alertdialog");
    const confirmBtn = document.createElement("button");
    confirmBtn.textContent = "Discard";
    alertDialog.append(confirmBtn);
    document.body.append(alertDialog);

    await act(async () => {
      root.render(
        <MobileNavDrawer
          open={true}
          onClose={vi.fn()}
          sections={[{ label: "Account", items: [] }]}
          currentPath="/settings"
          onLinkClick={vi.fn()}
        />,
      );
    });

    confirmBtn.focus();
    await act(async () => {
      root.render(
        <MobileNavDrawer
          open={false}
          onClose={vi.fn()}
          sections={[{ label: "Account", items: [] }]}
          currentPath="/settings"
          onLinkClick={vi.fn()}
        />,
      );
    });

    expect(document.activeElement).toBe(confirmBtn);
    triggerBtn.remove();
    alertDialog.remove();
  });
});
