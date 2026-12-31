// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Post, TaggedPersonRef } from "@/lib/types";

const m = vi.hoisted(() => ({
  toast: vi.fn(),
  setLocation: vi.fn(),
  onPostCreated: vi.fn(),
  onClose: vi.fn(),
  people: [
    { id: "u-bob", username: "bob_builder", displayName: "Bob Builder" },
    { id: "u-ada", username: "ada_lovelace", displayName: "Ada Lovelace" },
  ] as TaggedPersonRef[],
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/", m.setLocation],
  Link: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-alice", uid: "user-alice", displayName: "Alice" },
    profile: { id: "user-alice", username: "alice", displayName: "Alice" },
    isGuest: false,
    loading: false,
  }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock("@/hooks/use-database", () => ({
  useDatabase: () => ({ brains: [], localBrains: [], deleteBrain: vi.fn(), exportData: vi.fn() }),
  useDeviceBrains: () => ({ brains: [], localBrains: [] }),
}));
vi.mock("@/hooks/use-discover", () => ({
  useUserSearch: (q: string) => ({
    data: q.length >= 3
      ? m.people
          .filter((p) => p.username.includes(q.toLowerCase()) || p.displayName.toLowerCase().includes(q.toLowerCase()))
          .map((p) => ({
            id: p.id ?? p.username,
            username: p.username,
            displayName: p.displayName,
            avatarUrl: null,
            followerCount: 1,
          }))
      : [],
    isFetching: false,
  }),
}));
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/composer-draft", () => ({
  EMPTY_COMPOSER_DRAFT: {
    postType: "post",
    content: "",
    title: "",
    tags: [],
    tagInput: "",
    details: "",
    audience: "private",
    communityId: "",
    brainId: "",
    question: null,
    editPolicy: "owner_only",
    depositType: "none",
    depositFields: {},
    isEventMode: false,
    eventTitle: "",
    eventDate: "",
    eventTime: "",
    eventLocation: "",
  },
  loadComposerDraft: () => null,
  saveComposerDraft: vi.fn(),
  clearComposerDraft: vi.fn(),
  hasDraftContent: () => false,
}));

import { MentionTagTextarea } from "./MentionTagTextarea";
import { PostCreator } from "./PostCreator";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string, caret = value.length) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.setSelectionRange?.(caret, caret);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  vi.clearAllMocks();
  m.onPostCreated.mockResolvedValue({
    status: "saved-locally",
    postId: "created-1",
    reason: "local-only-build",
    reviewQueued: false,
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
});

describe("MentionTagTextarea & PostCreator tagging integration", () => {
  it("completes @mentions and #hashtags from real candidates", async () => {
    const selectedMentions: TaggedPersonRef[] = [];
    const selectedHashtags: string[] = [];
    let current = "";
    const renderBox = async () => {
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <MentionTagTextarea
              value={current}
              onChangeValue={(v) => {
                current = v;
              }}
              onMentionSelected={(p) => selectedMentions.push(p)}
              onHashtagSelected={(t) => selectedHashtags.push(t)}
              extraPeople={m.people}
              extraTags={["alignment"]}
              placeholder="Write here"
            />
          </QueryClientProvider>,
        );
      });
    };

    await renderBox();
    const textarea = container.querySelector("textarea")!;
    await act(async () => setInputValue(textarea, "Hello @bob", 10));
    await renderBox();

    const mentionOption = Array.from(container.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes("Bob Builder"),
    ) as HTMLElement | undefined;
    expect(mentionOption).toBeTruthy();

    await act(async () => {
      mentionOption!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(current).toBe("Hello @bob_builder ");
    expect(selectedMentions.map((p) => p.username)).toEqual(["bob_builder"]);

    await renderBox();
    await act(async () => setInputValue(textarea, "Hello @bob_builder #align", 25));
    await renderBox();

    const tagOption = Array.from(container.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes("#alignment"),
    ) as HTMLElement | undefined;
    expect(tagOption).toBeTruthy();

    await act(async () => {
      tagOption!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(current).toBe("Hello @bob_builder #alignment ");
    expect(selectedHashtags).toEqual(["alignment"]);
  });

  it("submits PostCreator with Circle context, tags, mentions, and closes without window.confirm on expected local save", async () => {
    const confirmSpy = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmSpy);

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <PostCreator
            isOpen
            onClose={m.onClose}
            onPostCreated={m.onPostCreated}
            communities={[{ id: "c-systems", name: "Systems Lab" }]}
            initialCommunityId="c-systems"
          />
        </QueryClientProvider>,
      );
    });

    const contentArea = document.body.querySelector("textarea") as HTMLTextAreaElement;
    expect(contentArea).toBeTruthy();
    await act(async () => {
      setInputValue(contentArea, "Testing Circle update with @bob_builder #resilience");
    });

    const tagInput = document.body.querySelector('input[placeholder*="Add tag"]') as HTMLInputElement;
    expect(tagInput).toBeTruthy();
    await act(async () => {
      setInputValue(tagInput, "systems");
    });
    const addTagBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Add",
    );
    expect(addTagBtn).toBeTruthy();
    await act(async () => addTagBtn!.click());

    await act(async () => {
      setInputValue(tagInput, "feedback-loops,");
    });

    const submitBtn = document.getElementById("btn-submit-post") as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();

    await act(async () => submitBtn.click());
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(m.onPostCreated).toHaveBeenCalledTimes(1);

    const submitted = m.onPostCreated.mock.calls[0][0] as Post;
    expect(submitted.communityId).toBe("c-systems");
    expect(submitted.communityName).toBe("Systems Lab");
    expect(submitted.tags).toEqual(expect.arrayContaining(["systems", "feedback-loops", "resilience"]));
    expect(submitted.mentions?.map((p) => p.username)).toEqual(["bob_builder"]);
    expect(m.onClose).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });
});
