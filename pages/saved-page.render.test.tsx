import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("wouter", () => ({
  useLocation: () => ["/saved", () => undefined],
}));

vi.mock("@/hooks/use-profile", () => ({
  useProfile: () => ({ profile: { id: "owner-1", bookmarkedPostIds: [] } }),
}));

vi.mock("@/hooks/use-saved-posts", () => ({
  useSavedPosts: () => ({
    items: [],
    isLoading: false,
    isSaved: () => false,
    toggleSaved: async () => true,
    remove: async () => undefined,
    refresh: async () => undefined,
  }),
}));

vi.mock("@/hooks/use-boards", () => ({
  useBoards: () => ({
    boards: [],
    createBoard: async () => "board-1",
    addPin: async () => undefined,
    loadPins: async () => [],
    isLoading: false,
    refresh: async () => undefined,
  }),
}));

import { SavedPage } from "./SavedPage";

describe("Saved page", () => {
  it("renders the reference layout: tabs, filter and honest empty state", () => {
    const html = renderToStaticMarkup(<SavedPage />);
    expect(html).toContain("Saved");
    expect(html).toContain("Saved items");
    expect(html).toContain("Collections");
    // Radix Select does not serialise its selected label during SSR, so assert
    // the accessible control instead of its visual text.
    expect(html).toContain('aria-label="Filter by type"');
    expect(html).toContain("Nothing saved yet");
    expect(html).toContain("on this device");
  });

  it("does not promise cloud sync for saves", () => {
    const html = renderToStaticMarkup(<SavedPage />).toLowerCase();
    expect(html).not.toContain("synced across devices");
    expect(html).not.toContain("facebook");
  });
});
