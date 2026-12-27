/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadLocalSearchRecords: vi.fn(),
}));
vi.mock("@/lib/local-search", () => ({ loadLocalSearchRecords: mocks.loadLocalSearchRecords }));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/components/auth/AuthContext", () => ({ useAuth: () => ({ user: { uid: "account-a" } }) }));
vi.mock("@/hooks/use-communities", () => ({ useCommunities: () => ({ communities: [], isLoading: false }) }));
vi.mock("@/hooks/use-discover", () => ({
  useUserSearch: () => ({ data: [], isLoading: false }),
  useFollowUser: () => ({ isFeatureEnabled: false, isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/RuntimeEngine", () => ({ RuntimeEngine: () => null }));
vi.mock("@/components/BrainDrawer", () => ({ BrainDrawer: () => null }));
vi.mock("@/lib/delete-brain", () => ({ deleteBrainData: vi.fn() }));

import { LEGACY_RECENT_SEARCHES_KEY, recentSearchesKey } from "@/lib/recent-searches";
import { SearchPage } from "./SearchPage";

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
});

describe("owner-scoped search privacy", () => {
  it("loads only the active account's local records and does not claim search is disabled", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.history.replaceState({}, "", "/search?q=secret");
    mocks.loadLocalSearchRecords.mockResolvedValue({ brains: [], posts: [] });
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);

    try {
      await act(async () => { root.render(<SearchPage />); });
      expect(mocks.loadLocalSearchRecords).toHaveBeenCalledWith("account-a");
      expect(element.textContent).toContain("Brains and posts are searched on this device");
      expect(element.textContent).not.toContain("Brain and post search is temporarily unavailable");
      expect(element.textContent).not.toContain("secret brain");
      expect(element.textContent).not.toContain("secret post");
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });

  it("never re-writes recent searches to the legacy browser-wide localStorage key", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.history.replaceState({}, "", "/search?q=privacy+check");
    mocks.loadLocalSearchRecords.mockResolvedValue({ brains: [], posts: [] });
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);

    try {
      await act(async () => { root.render(<SearchPage />); });
      const form = element.querySelector("form");
      expect(form).not.toBeNull();
      await act(async () => {
        form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });

      expect(localStorage.getItem(LEGACY_RECENT_SEARCHES_KEY)).toBeNull();
      expect(JSON.parse(localStorage.getItem(recentSearchesKey("account-a")) ?? "[]")).toEqual([
        "privacy check",
      ]);

      // Clearing search input reveals Recent Searches so we can exercise recent click + removal too.
      const clearBtn = element.querySelector('button[aria-label="Clear search"]') as HTMLButtonElement | null;
      expect(clearBtn).not.toBeNull();
      await act(async () => { clearBtn!.click(); });

      const removeBtn = element.querySelector('button[aria-label="Remove privacy check from recent searches"]') as HTMLButtonElement | null;
      expect(removeBtn).not.toBeNull();
      await act(async () => { removeBtn!.click(); });

      expect(localStorage.getItem(LEGACY_RECENT_SEARCHES_KEY)).toBeNull();
      expect(JSON.parse(localStorage.getItem(recentSearchesKey("account-a")) ?? "[]")).toEqual([]);
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  });
});
