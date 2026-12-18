/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F6: "Refresh Local Data" must be owner-scoped. It is gated by the
 * AdminGateDialog phrase, but the phrase is an accidental-wipe guard, not a
 * boundary — the action itself must never clear another account's rows.
 */
const mock = vi.hoisted(() => ({
  toast: vi.fn(),
  get: vi.fn(async () => undefined),
  getStrict: vi.fn(async () => undefined),
  getAllStrict: vi.fn(),
  clearAllStrict: vi.fn(),
  clearAll: vi.fn(),
  clearOwnedLocalData: vi.fn(async () => ({ brains: 1 })),
}));
vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("@/lib/local-analytics-control", () => ({
  getLocalAnalyticsControl: vi.fn(async () => ({ enabled: true, epoch: 0 })),
  setLocalAnalyticsEnabled: vi.fn(async () => undefined),
  clearLocalAnalytics: vi.fn(async () => undefined),
  LOCAL_ANALYTICS_CHANGE: "test-activity-change",
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ theme: "light", setTheme: vi.fn() }) }));
vi.mock("@/feed/PeopleYouMayKnow", () => ({ PeopleYouMayKnow: () => null }));
vi.mock("@/feed/FindFriendsFromContacts", () => ({ FindFriendsFromContacts: () => null }));
vi.mock("@/feed/FindFriendsFromGmail", () => ({ FindFriendsFromGmail: () => null }));
vi.mock("@/feed/FollowingList", () => ({ FollowingList: () => null }));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "local-user-a" }, profile: null, updateProfileData: vi.fn(), logOut: vi.fn() }),
}));

import { SettingsPage } from "../pages/SettingsPage";

let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mock.clearOwnedLocalData.mockResolvedValue({ brains: 1 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openRefreshDialog() {
  await act(async () => root.render(<SettingsPage />));
  await act(async () => container.querySelector<HTMLButtonElement>("#advanced > button")?.click());
  const refresh = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Refresh Local Data"),
  );
  await act(async () => refresh?.click());
}

describe("settings refresh-local-data scope (F6)", () => {
  it("explains that only the active account's records are cleared", async () => {
    await openRefreshDialog();
    // The dialog is portal-rendered, so read the whole document body.
    const dialog = document.body.textContent ?? "";
    expect(dialog).toContain("clears the local records explicitly owned by the active account");
    expect(dialog).toContain("Other accounts on this browser, unowned legacy records");
  });

  it("clears only the active account's owned records after the phrase gate", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    await openRefreshDialog();
    const input = document.querySelector<HTMLInputElement>("#admin-phrase");
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "im admin");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirmButton = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Refresh data & reload"),
    );
    expect(confirmButton?.disabled).toBe(false);
    await act(async () => confirmButton?.click());
    expect(mock.clearOwnedLocalData).toHaveBeenCalledWith("local-user-a");
    expect(mock.clearAll).not.toHaveBeenCalled();
    expect(mock.clearAllStrict).not.toHaveBeenCalled();
  });
});
