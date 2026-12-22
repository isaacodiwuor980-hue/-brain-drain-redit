// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Post } from "@/lib/types";

/**
 * A note's reading background is stored on the post and must survive the round
 * trip to the card. Unknown or missing values render the default surface, so a
 * legacy note never appears broken.
 */

vi.mock("wouter", () => ({
  useLocation: () => ["/", vi.fn()],
  Link: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/use-profile", () => ({ useProfile: () => ({ profile: null }) }));
vi.mock("@/hooks/use-boards", () => ({
  useBoards: () => ({ boards: [], createBoard: vi.fn(), addPin: vi.fn() }),
}));
vi.mock("@/hooks/use-saved-posts", () => ({
  useSavedPosts: () => ({ isSaved: () => false, toggleSaved: vi.fn() }),
}));
vi.mock("@/hooks/use-social", () => ({ useSocial: () => ({ addPost: vi.fn() }) }));
vi.mock("@/hooks/use-communities", () => ({ useCommunities: () => ({ communities: [] }) }));
vi.mock("@/hooks/use-messages", () => ({
  useMessages: () => ({ addConversation: vi.fn(), addMessage: vi.fn() }),
}));
vi.mock("@/hooks/use-online-status", () => ({ useOnlineStatus: () => "online" }));
vi.mock("@/hooks/use-weighted-post-vote", () => ({
  useWeightedPostVote: () => ({ isAvailable: false, isFetching: false, state: undefined, vote: vi.fn() }),
}));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/db", () => ({ idb: { get: vi.fn(async () => undefined), put: vi.fn(async () => {}) } }));
vi.mock("./CommentThreadModal", () => ({ CommentThreadModal: () => null }));

import { PostCard } from "./PostCard";

const basePost: Post = {
  id: "note-1",
  userId: "me",
  authorName: "Isaac Aura",
  topicId: "general",
  content: "Reading notes",
  postType: "note",
  noteAttachments: [{ type: "text", data: "Body of the note" }],
  reactions: { upvote: 0, downvote: 0 },
  commentCount: 0,
  createdAt: Date.now(),
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(post: Post) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<PostCard post={post} onReact={() => {}} />);
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("note background rendering", () => {
  it("renders the stored reading surface", async () => {
    await render({ ...basePost, noteBackground: "sage" });

    expect(container.querySelector(".bg-emerald-50")).toBeTruthy();
    expect(container.textContent).toContain("Body of the note");
  });

  it("uses the default surface for a note without a background", async () => {
    await render(basePost);

    expect(container.querySelector(".bg-emerald-50")).toBeNull();
    expect(container.querySelector(".bg-amber-50")).toBeNull();
    expect(container.textContent).toContain("Body of the note");
  });

  it("falls back to the default surface for an unknown stored value", async () => {
    await render({ ...basePost, noteBackground: "chartreuse" as Post["noteBackground"] });

    expect(container.querySelector(".bg-emerald-50")).toBeNull();
    expect(container.textContent).toContain("Body of the note");
  });
});
