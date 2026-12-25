// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Community } from "@/lib/types";

/**
 * Behavioural coverage for the Circle page: the group header, the tab strip, the
 * device-only People list (no invented roles) and the Files gap. Heavy children
 * are stubbed so the assertions are about this page's own decisions.
 */

const community: Community = {
  id: "circle-1",
  name: "HIV functional cure",
  description: "Reading group for cure research.",
  memberCount: 3,
  memberNames: ["Isaac Aura", "Joy W."],
  privacy: "restricted",
  tags: ["health"],
  category: "Health",
  joinStatus: "member",
  role: "contributor",
};

// Mutable route id so a test can move between two Circles in one root.
const route = vi.hoisted(() => ({ id: "circle-1" }));

vi.mock("wouter", () => ({
  useParams: () => ({ id: route.id }),
  useLocation: () => [`/circles/${route.id}`, vi.fn()],
  Link: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({
    communities: [
      community,
      {
        id: "circle-2",
        name: "Second Circle",
        description: "Another Circle.",
        memberCount: 1,
        privacy: "public",
        joinStatus: "not_member",
      },
    ],
    isLoading: false,
    joinCommunity: vi.fn(),
    leaveCommunity: vi.fn(async () => undefined),
    cancelJoinRequest: vi.fn(async () => undefined),
    isJoining: false,
    isLeaving: false,
    isCancelling: false,
    fetchMembers: vi.fn(async () => []),
    previewInvitation: vi.fn(async () => { throw new Error("unused"); }),
    acceptInvitation: vi.fn(async () => ({ joinStatus: "member", alreadyMember: false })),
    isShared: false,
    promoteToCurator: vi.fn(),
    demoteToContributor: vi.fn(),
    makeObserver: vi.fn(),
    transferStewardship: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-circle-data", () => ({
  ROOM_LIBRARY_ENABLED: false,
  useCheckins: () => ({ checkins: [], addCheckin: vi.fn(async () => undefined) }),
  useRoomLibrary: () => ({ entries: [], addLibraryEntry: vi.fn(async () => undefined) }),
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "local-user" } }),
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

vi.mock("@/components/feed/PostCard", () => ({
  PostCard: ({ post }: { post: { content: string } }) => <div>{post.content}</div>,
}));

vi.mock("@/components/community/CircleRootAdmin", () => ({
  CircleRootAdmin: () => <div>Admin tools</div>,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import CirclePage from "./CirclePage";

let container: HTMLDivElement;
let root: Root;

function render() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <CirclePage />
      </QueryClientProvider>,
    );
  });
}

function clickTab(label: string) {
  const tab = Array.from(document.querySelectorAll('[role="tab"]')).find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (!tab) throw new Error(`No tab labelled ${label}`);
  act(() => {
    (tab as HTMLElement).click();
  });
}

beforeEach(() => {
  route.id = "circle-1";
  localStorage.clear();
  if (root) act(() => root.unmount());
  document.body.innerHTML = "";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

describe("Circle page", () => {
  it("renders the group header with privacy, members and your role", () => {
    render();
    const text = document.body.textContent ?? "";
    expect(text).toContain("HIV functional cure");
    expect(text).toContain("Approval required");
    expect(text).toContain("3 members");
    expect(text).toContain("You are a contributor");
  });

  it("shows the five reference tabs and starts on Discussion", () => {
    render();
    const tabs = Array.from(document.querySelectorAll('[role="tab"]')).map((tab) =>
      tab.textContent?.replace("not available", "").trim(),
    );
    expect(tabs).toEqual(["Discussion", "Events", "People", "About", "Files"]);
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      "Discussion",
    );
  });

  it("lists device-only members without inventing roles", () => {
    render();
    clickTab("People");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Isaac Aura");
    expect(text).toContain("Joy W.");
    expect(text).toContain("Role not recorded");
    expect(text).toContain("on this device only");
    // No role select is offered outside a shared Circle.
    expect(document.querySelector('select[aria-label^="Role for"]')).toBeNull();
  });

  it("states the Files gap instead of showing an empty library", () => {
    render();
    clickTab("Files");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Files are not available");
    expect(text).toContain("no file store");
  });

  it("shows About rows from stored values only", () => {
    render();
    clickTab("About");
    const text = document.body.textContent ?? "";
    expect(text).toContain("About this Circle");
    expect(text).toContain("Privacy");
    expect(text).toContain("Health");
    expect(text).toContain("Not connected yet");
    expect(text).toContain("Activity log");
  });

  it("exposes the tab strip as a WAI-ARIA tablist with a matching tabpanel", () => {
    render();
    expect(document.querySelector('[role="tablist"]')).not.toBeNull();
    const panel = document.querySelector('[role="tabpanel"]');
    expect(panel?.getAttribute("aria-labelledby")).toBe("circle-tab-discussion");
    expect(document.getElementById("circle-tab-discussion")?.getAttribute("aria-controls")).toBe(
      "circle-panel-discussion",
    );
    // Only the selected tab is in the tab order.
    expect(document.getElementById("circle-tab-discussion")?.getAttribute("tabindex")).toBe("0");
    expect(document.getElementById("circle-tab-people")?.getAttribute("tabindex")).toBe("-1");
  });

  it("moves between tabs with the arrow keys", () => {
    render();
    const discussion = document.getElementById("circle-tab-discussion");
    if (!discussion) throw new Error("No discussion tab");
    act(() => {
      discussion.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      "Events",
    );
    expect(document.activeElement?.id).toBe("circle-tab-events");
  });

  it("resets per-Circle state when the reader moves to another Circle", () => {
    render();
    clickTab("People");
    expect(document.body.textContent).toContain("HIV functional cure");

    route.id = "circle-2";
    render();

    expect(document.body.textContent).toContain("Second Circle");
    expect(document.body.textContent).not.toContain("HIV functional cure");
    // A fresh Circle starts on Discussion, not on the previous Circle's tab.
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      "Discussion",
    );
  });

  it("keeps the Circle menu in the right rail", () => {
    render();
    expect(document.body.textContent).toContain("Circle menu");
    expect(document.body.textContent).toContain("See all");
  });
});
