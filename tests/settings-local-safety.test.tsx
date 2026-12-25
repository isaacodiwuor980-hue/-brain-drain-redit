/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ toast: vi.fn(), get: vi.fn(async () => undefined), getAllStrict: vi.fn(), clearAllStrict: vi.fn(), clearOwnedLocalData: vi.fn(), getLocalAnalyticsControl: vi.fn(async () => ({enabled:true,epoch:0})), setLocalAnalyticsEnabled: vi.fn(async (_value: boolean) => undefined), clearLocalAnalytics: vi.fn(async () => undefined) }));
vi.mock("@/lib/db", () => ({ idb: mock }));
vi.mock("@/lib/local-analytics-control", () => ({ getLocalAnalyticsControl: mock.getLocalAnalyticsControl, setLocalAnalyticsEnabled: mock.setLocalAnalyticsEnabled, clearLocalAnalytics: mock.clearLocalAnalytics, LOCAL_ANALYTICS_CHANGE: "test-activity-change" }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ theme: "light", setTheme: vi.fn() }) }));
vi.mock("@/feed/PeopleYouMayKnow", () => ({ PeopleYouMayKnow: () => <div data-testid="people-you-may-know">People you may know</div> }));
vi.mock("@/feed/FindFriendsFromContacts", () => ({ FindFriendsFromContacts: () => <div data-testid="contact-discovery">Find friends from contacts</div> }));
vi.mock("@/feed/FindFriendsFromGmail", () => ({ FindFriendsFromGmail: () => <div data-testid="gmail-discovery">Find Gmail friends</div> }));
vi.mock("@/feed/FollowingList", () => ({ FollowingList: () => <div data-testid="following-list">People you follow</div> }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: { uid: "local-user-a" }, profile: null, updateProfileData: vi.fn(), logOut: vi.fn() }) }));
import { SettingsPage } from "../pages/SettingsPage";
let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks(); container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe("settings local data controls", () => {
  it("places people and contact discovery in Settings", async () => {
    await act(async () => root.render(<SettingsPage />));
    const section = container.querySelector<HTMLElement>("#discovery");
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain("Discover people");
    expect(section?.querySelector('[data-testid="people-you-may-know"]')).not.toBeNull();
    expect(section?.querySelector('[data-testid="contact-discovery"]')).not.toBeNull();
    expect(section?.querySelector('[data-testid="gmail-discovery"]')).not.toBeNull();
    expect(section?.querySelector('[data-testid="following-list"]')).not.toBeNull();
  });
  it("discloses local-only scope and cancels destructive clear when declined", async () => {
    await act(async () => root.render(<SettingsPage />));
    const advanced = container.querySelector<HTMLButtonElement>("#advanced > button");
    await act(async () => advanced?.click());
    expect(container.textContent).toContain("Export selected local data");
    expect(container.textContent).toContain("Other accounts, unowned legacy records, cloud data, posts, private settings and unlisted stores are excluded");
    expect(container.textContent).toContain("not a complete account export or backup");
    expect(container.textContent).toContain("does not delete your account or cloud data");
    const confirm = vi.fn().mockReturnValue(false); vi.stubGlobal("confirm", confirm);
    const clear = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Clear local browser data"));
    await act(async () => clear?.click());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("cloud data will be preserved"));
    expect(mock.clearAllStrict).not.toHaveBeenCalled();
  });
  it("offers an account-backed discoverability control without overstating its privacy scope", async () => {
    await act(async () => root.render(<SettingsPage />));
    await act(async () => container.querySelector<HTMLButtonElement>("#privacy > button")?.click());
    expect(container.textContent).toContain("Appear in people search and recommendations");
    expect(container.textContent).toContain("excluded from public people search and profile suggestions");
    expect(container.textContent).toContain("does not hide explicitly public posts or Brains");
    expect(container.textContent).toContain("does not delete activity already sent, control other devices, or stop other analytics services");
    const activitySwitch = container.querySelector<HTMLButtonElement>('[aria-labelledby="local-activity-label"]');
    expect(activitySwitch?.getAttribute("aria-checked")).toBe("true");
    await act(async () => activitySwitch?.click());
    expect(mock.setLocalAnalyticsEnabled).toHaveBeenCalledWith(false, "local-user-a");
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));
    await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Clear saved browser activity"))?.click());
    expect(mock.clearLocalAnalytics).not.toHaveBeenCalled();
  });
  it("reports an unreadable store instead of claiming a complete export", async () => {
    await act(async () => root.render(<SettingsPage />));
    await act(async () => container.querySelector<HTMLButtonElement>("#advanced > button")?.click());
    mock.getAllStrict.mockRejectedValueOnce(new Error("blocked"));
    await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Export selected local data"))?.click());
    expect(mock.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Local export failed", variant: "destructive" }));
  });
  it("reports failure rather than claiming data was cleared", async () => {
    await act(async () => root.render(<SettingsPage />));
    await act(async () => container.querySelector<HTMLButtonElement>("#advanced > button")?.click());
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true)); mock.clearOwnedLocalData.mockRejectedValueOnce(new Error("blocked"));
    await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Clear local browser data"))?.click());
    expect(mock.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not clear account data", variant: "destructive" }));
  });
  it("renders a read-only Developer & Diagnostics section showing frozen gate posture", async () => {
    await act(async () => root.render(<SettingsPage />));
    const developer = container.querySelector<HTMLButtonElement>("#developer > button");
    expect(developer).not.toBeNull();
    await act(async () => developer?.click());
    expect(container.textContent).toContain("Developer & Diagnostics");
    expect(container.textContent).toContain("Client feature gates cannot override server-side release authorization");
    expect(container.textContent).toContain("All frozen (false)");
    expect(container.querySelector('a[href="/data-quality"]')).not.toBeNull();
  });
});
