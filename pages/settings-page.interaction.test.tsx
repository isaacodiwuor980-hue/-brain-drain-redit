// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  profile: { displayName: "Isaac Aura", bio: "Builder", isDiscoverable: true },
  user: { uid: "owner-1", email: "isaac@example.com", displayName: "Isaac Aura" },
}));

vi.mock("@/lib/theme", () => ({ useTheme: () => ({ theme: "system", setTheme: vi.fn() }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: mocks.user,
    profile: mocks.profile,
    updateProfileData: vi.fn(async () => undefined),
    logOut: vi.fn(),
  }),
}));
vi.mock("@/lib/user-data", () => ({ isGuestUser: () => false }));
vi.mock("@/lib/db", () => ({
  idb: {
    getStrict: vi.fn(async () => ({ notifications: true })),
    putStrict: vi.fn(async () => undefined),
    clearOwnedLocalData: vi.fn(async () => ({})),
  },
}));
vi.mock("@/lib/local-analytics-control", () => ({
  LOCAL_ANALYTICS_CHANGE: "mindspool-local-analytics-change",
  getLocalAnalyticsControl: vi.fn(async () => ({ enabled: false })),
  setLocalAnalyticsEnabled: vi.fn(async () => undefined),
  clearLocalAnalytics: vi.fn(async () => undefined),
}));
vi.mock("@/lib/data-maintenance", () => ({ refreshLocalData: vi.fn(async () => ({})) }));
vi.mock("@/lib/local-data-export", () => ({ collectLocalExport: vi.fn(async () => ({})) }));
vi.mock("@/feed/PeopleYouMayKnow", () => ({ PeopleYouMayKnow: () => null }));
vi.mock("@/feed/FindFriendsFromContacts", () => ({ FindFriendsFromContacts: () => null }));
vi.mock("@/feed/FindFriendsFromGmail", () => ({ FindFriendsFromGmail: () => null }));
vi.mock("@/feed/FollowingList", () => ({ FollowingList: () => null }));
vi.mock("@/components/ui/display-preferences-card", () => ({ DisplayPreferencesCard: () => null }));
vi.mock("@/components/ui/admin-gate-dialog", () => ({ AdminGateDialog: () => null }));

import { SettingsPage } from "./SettingsPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("SettingsPage navigation", () => {
  it("expands collapsed Privacy & Notifications and Advanced sections when clicked from sidebar", async () => {
    await act(async () => {
      root.render(<SettingsPage />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain("Push Notifications");
    expect(container.textContent).not.toContain("Export selected local data");

    const nav = container.querySelector("aside nav")!;
    const privacyNavBtn = Array.from(nav.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Privacy & Notifications"),
    )!;
    const advancedNavBtn = Array.from(nav.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Advanced"),
    )!;

    act(() => privacyNavBtn.click());
    expect(container.textContent).toContain("Push Notifications");

    await act(async () => {
      advancedNavBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Export selected local data");
  });
});
