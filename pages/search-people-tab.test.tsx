/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  useUserSearch: vi.fn(),
  useFollowUser: vi.fn(),
  loadLocalSearchRecords: vi.fn(),
}));

vi.mock("@/hooks/use-discover", () => ({
  useUserSearch: (...args: unknown[]) => mocks.useUserSearch(...args),
  useFollowUser: () => mocks.useFollowUser(),
}));
vi.mock("@/lib/local-search", () => ({
  loadLocalSearchRecords: (...args: unknown[]) => mocks.loadLocalSearchRecords(...args),
}));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({ communities: [], isLoading: false }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/RuntimeEngine", () => ({ RuntimeEngine: () => null }));
vi.mock("@/components/BrainDrawer", () => ({ BrainDrawer: () => null }));
vi.mock("@/lib/delete-brain", () => ({ deleteBrainData: vi.fn() }));

import { SearchPage } from "./SearchPage";

const person = {
  id: "00000000-0000-4000-8000-000000000002",
  username: "discoverable_user",
  displayName: "Discoverable User",
  avatarUrl: null,
  followerCount: 7,
};

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.loadLocalSearchRecords.mockResolvedValue({ brains: [], posts: [] });
  mocks.useFollowUser.mockReturnValue({ isFeatureEnabled: false, isPending: false, mutate: vi.fn() });
  mocks.useUserSearch.mockReturnValue({
    data: [person],
    isLoading: false,
    isError: false,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.replaceState({}, "", "/");
});

/** Radix tabs activate on pointer-down, so a plain click is not enough. */
function clickTab(label: string) {
  const trigger = Array.from(document.querySelectorAll('[role="tab"]')).find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (!trigger) throw new Error(`No tab labelled ${label}`);
  act(() => {
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  });
}

describe("Search page People discovery", () => {
  it("exposes a reachable People tab that renders server people results", async () => {
    // Regression: the People panel existed but had no TabsTrigger, so no user
    // could ever reach it and /discover/search-users had no visible consumer.
    window.history.replaceState({}, "", "/search?q=discoverable");
    await act(async () => { root.render(<SearchPage />); });
    await act(async () => { await Promise.resolve(); });

    const tabs = Array.from(document.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent ?? "");
    expect(tabs.some((label) => label.startsWith("People"))).toBe(true);

    clickTab("People");
    expect(document.body.textContent).toContain("Discoverable User");
    expect(document.body.textContent).toContain("@discoverable_user");
    // The follower count is real data from the directory projection.
    expect(document.body.textContent).toContain("7 followers");
    // Follow stays explicitly paused while its release gates remain closed.
    expect(document.body.textContent).toContain("Follow paused");
    expect(document.body.textContent).not.toContain("Public profile details are not available in this version.");
  });

  it("surfaces people in the All tab as well as the People tab", async () => {
    window.history.replaceState({}, "", "/search?q=discoverable");
    await act(async () => { root.render(<SearchPage />); });
    await act(async () => { await Promise.resolve(); });

    // All tab is the default panel.
    expect(document.body.textContent).toContain("People (1)");
    expect(document.body.textContent).toContain("Discoverable User");
  });

  it("distinguishes a people-search outage from a genuinely empty result", async () => {
    window.history.replaceState({}, "", "/search?q=discoverable");
    mocks.useUserSearch.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    await act(async () => { root.render(<SearchPage />); });
    await act(async () => { await Promise.resolve(); });

    clickTab("People");
    expect(document.body.textContent).toContain("People search is temporarily unavailable.");
    expect(document.body.textContent).not.toContain("No people found matching");
  });

  it("explains the 3-character minimum when the query is too short", async () => {
    window.history.replaceState({}, "", "/search?q=ab");
    mocks.useUserSearch.mockReturnValue({ data: [], isLoading: false, isError: false });
    await act(async () => { root.render(<SearchPage />); });
    await act(async () => { await Promise.resolve(); });

    clickTab("People");
    expect(document.body.textContent).toContain("Type at least 3 characters to search people.");
  });

  it("offers a real Follow action only when the Following release gates are open", async () => {
    const mutate = vi.fn();
    mocks.useFollowUser.mockReturnValue({ isFeatureEnabled: true, isPending: false, mutate });
    window.history.replaceState({}, "", "/search?q=discoverable");
    await act(async () => { root.render(<SearchPage />); });
    await act(async () => { await Promise.resolve(); });

    clickTab("People");
    expect(document.body.textContent).not.toContain("Follow paused");
    const followButton = Array.from(document.querySelectorAll("button")).find(
      (button) => button.getAttribute("aria-label") === "Follow Discoverable User",
    );
    expect(followButton).toBeTruthy();
    await act(async () => { followButton?.click(); });
    expect(mutate).toHaveBeenCalledWith(person.id, expect.any(Object));
  });

  it("opens the People tab from a /search?tab=people deep link", async () => {
    window.history.replaceState({}, "", "/search?tab=people&q=discoverable");
    await act(async () => { root.render(<SearchPage />); });
    await act(async () => { await Promise.resolve(); });

    const selected = document.querySelector('[role="tab"][aria-selected="true"], [role="tab"][data-state="active"]');
    expect(selected?.textContent).toContain("People");
    expect(document.body.textContent).toContain("Discoverable User");
  });

  it("shows a people-search prompt on /search?tab=people before any query is typed", async () => {
    window.history.replaceState({}, "", "/search?tab=people");
    await act(async () => { root.render(<SearchPage />); });
    await act(async () => { await Promise.resolve(); });

    expect(document.body.textContent).toContain("Find people");
    expect(document.body.textContent).toContain("Type at least 3 characters to search public profiles");
  });
});
