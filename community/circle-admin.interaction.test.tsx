// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactNode } from "react";
import type { Community } from "@/lib/types";

/**
 * Interaction coverage for the Circle admin tabs: the tab switch works with the
 * real Radix Tabs, the tag editor enforces the curated 2-tag cap and saves
 * through the hook, and the badges panel never claims admin authority.
 */

const { toastSpy, updateCircleTags, updateCircleDetails } = vi.hoisted(() => ({
  toastSpy: vi.fn(),
  updateCircleTags: vi.fn(async () => undefined),
  updateCircleDetails: vi.fn(async () => undefined),
}));

vi.mock("@/components/ui/sheet", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Sheet: Pass,
    SheetContent: Pass,
    SheetHeader: Pass,
    SheetTitle: Pass,
    SheetDescription: Pass,
    SheetTrigger: Pass,
  };
});

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));

const community: Community = {
  id: "circle-1",
  name: "AI Safety",
  description: "Alignment reading group.",
  memberCount: 12,
  active: true,
  joinStatus: "member",
  role: "steward",
  privacy: "public",
  tags: ["ai"],
};

const state: { communities: Community[]; shared: boolean } = { communities: [community], shared: false };

vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({
    communities: state.communities,
    isShared: state.shared,
    updateCharter: vi.fn(async () => undefined),
    updateCircleDetails,
    updateCircleTags,
    transferStewardship: vi.fn(async () => undefined),
    promoteToCurator: vi.fn(async () => undefined),
    demoteToContributor: vi.fn(async () => undefined),
    makeObserver: vi.fn(async () => undefined),
    approveJoinRequest: vi.fn(async () => undefined),
    fetchMembers: vi.fn(async () => []),
  }),
}));

import { CircleRootAdmin } from "./CircleRootAdmin";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  toastSpy.mockClear();
  updateCircleTags.mockClear();
  updateCircleDetails.mockClear();
  state.communities = [community];
  state.shared = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

function mount() {
  act(() => {
    root.render(<CircleRootAdmin communityId="circle-1" communityName="AI Safety" />);
  });
}

/** Radix tabs activate on pointer-down, so plain .click() is not enough. */
function clickTab(label: string) {
  const trigger = Array.from(container.querySelectorAll('[role="tab"]')).find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (!trigger) throw new Error(`No tab labelled ${label}`);
  act(() => {
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`No button containing ${text}`);
  return button as HTMLButtonElement;
}

describe("Circle admin tabs", () => {
  it("switches panels and states that badges are not admin-assignable", () => {
    mount();
    clickTab("Badges");
    expect(container.textContent).toContain("Badges come from MindSpool, not from Circle admins");
    expect(container.textContent).toContain("cannot mint, grant or revoke them here");
  });

  it("enforces the curated 2-tag cap in the tag editor", () => {
    mount();
    clickTab("Tags");
    act(() => buttonByText("#research").click());
    act(() => buttonByText("#art").click());
    expect(container.textContent).toContain("Remove a tag first");
    const toggles = Array.from(container.querySelectorAll("button[aria-pressed]"));
    expect(toggles.filter((toggle) => toggle.getAttribute("aria-pressed") === "true")).toHaveLength(2);
  });

  it("saves the selected tags through the hook", async () => {
    mount();
    clickTab("Tags");
    act(() => buttonByText("#research").click());
    await act(async () => {
      buttonByText("Save tags").click();
    });
    expect(updateCircleTags).toHaveBeenCalledWith({ communityId: "circle-1", tags: ["ai", "research"] });
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Tags saved" }));
  });

  it("shows the locked reason instead of dead tag controls on a shared Circle", () => {
    state.shared = true;
    mount();
    clickTab("Tags");
    expect(container.textContent).toContain("no tag update endpoint");
    expect(container.querySelectorAll("button[aria-pressed]")).toHaveLength(0);
  });

  it("locks settings for a curator but leaves the review queue usable", () => {
    state.communities = [{ ...community, role: "curator" }];
    state.shared = false;
    mount();
    clickTab("Circle settings");
    expect(container.textContent).toContain("Only the Circle steward can change these settings");
    clickTab("Review queue");
    expect(container.textContent).toContain("Shared Circles are disabled in this build");
  });

  it("saves basic info through the details mutation", async () => {
    mount();
    clickTab("Circle settings");
    const nameInput = container.querySelector("#circle-name") as HTMLInputElement;
    expect(nameInput.value).toBe("AI Safety");
    await act(async () => {
      buttonByText("Save basic info").click();
    });
    expect(updateCircleDetails).toHaveBeenCalledWith({
      communityId: "circle-1",
      name: "AI Safety",
      description: "Alignment reading group.",
    });
  });
});
