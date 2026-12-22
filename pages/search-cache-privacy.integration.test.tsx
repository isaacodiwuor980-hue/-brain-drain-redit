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

import { SearchPage } from "./SearchPage";

afterEach(() => {
  vi.clearAllMocks();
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
});
