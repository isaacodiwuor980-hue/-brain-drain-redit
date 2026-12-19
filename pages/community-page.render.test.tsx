// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Community } from "@/lib/types";

/**
 * Behavioural coverage for the Circles destination. It had none: the list was
 * only source-guarded, which is how it shipped defaulting to the "People
 * discovery is not connected" panel instead of the Circles themselves.
 */

const route = vi.hoisted(() => ({ search: "", setLocation: vi.fn() }));

vi.mock("wouter", () => ({
  useSearch: () => route.search,
  useLocation: () => ["/community", route.setLocation],
  Link: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const circles: Community[] = [
  {
    id: "circle-1",
    name: "HIV functional cure",
    description: "Cure research reading group.",
    memberCount: 12,
    privacy: "restricted",
    joinStatus: "member",
    role: "steward",
    tags: ["health"],
  },
  {
    id: "circle-2",
    name: "Open source medicine",
    description: "Tooling for clinics.",
    memberCount: 3,
    privacy: "public",
    joinStatus: "not_member",
  },
];

vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({
    communities: circles,
    isLoading: false,
    joinCommunity: vi.fn(async () => undefined),
    leaveCommunity: vi.fn(async () => undefined),
    cancelJoinRequest: vi.fn(async () => undefined),
    isJoining: false,
    isLeaving: false,
    isCancelling: false,
    isShared: false,
  }),
}));

vi.mock("@/hooks/use-circle-data", () => ({
  useCheckins: () => ({ checkins: [], addCheckin: vi.fn(async () => undefined) }),
}));

vi.mock("@/components/auth/AuthContext", () => ({
  useAuth: () => ({ user: { uid: "local-user" } }),
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

vi.mock("@/components/community/CreateCircleDialog", () => ({
  CreateCircleDialog: () => <button type="button">New Circle</button>,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { CommunityPage } from "./CommunityPage";

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(<CommunityPage />);
  });
}

beforeEach(() => {
  route.search = "";
  route.setLocation.mockClear();
  if (root) act(() => root.unmount());
  document.body.innerHTML = "";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

describe("Circles destination", () => {
  it("opens on the Circles themselves, not on an unavailable panel", () => {
    render();
    const text = document.body.textContent ?? "";
    expect(text).toContain("HIV functional cure");
    expect(text).toContain("Open source medicine");
    expect(text).not.toContain("People discovery is not connected");
  });

  it("shows privacy and member count on each card", () => {
    render();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Approval required");
    expect(text).toContain("12 members");
    expect(text).toContain("Public Circle");
  });

  it("opens a Circle on its own page when the card is clicked", () => {
    render();
    const card = Array.from(document.querySelectorAll("div")).find((element) =>
      element.className.includes("cursor-pointer"),
    );
    if (!card) throw new Error("No Circle card");
    act(() => {
      (card as HTMLElement).click();
    });
    expect(route.setLocation).toHaveBeenCalledWith("/circles/circle-1");
  });

  it("forwards a legacy ?circle= address to the Circle page", () => {
    route.search = "?circle=circle-2";
    render();
    expect(route.setLocation).toHaveBeenCalledWith("/circles/circle-2");
  });
});
