// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Community } from "@/lib/types";
import type { SharedCircleBan, SharedCircleModerationEvent } from "@/lib/api/communities";

/**
 * Interaction coverage for the Circle admin tabs: the tab switch works with the
 * real Radix Tabs, the tag editor enforces the curated 2-tag cap and saves
 * through the hook, and the badges panel never claims admin authority.
 */

const {
  toastSpy,
  updateCircleTags,
  updateCircleDetails,
  updateCirclePrivacy,
  promoteSpy,
  makeObserverSpy,
  transferStewardshipSpy,
  approveJoinRequestSpy,
  fetchAdminsSpy,
  fetchBansSpy,
  fetchModerationAuditSpy,
  declineMemberSpy,
  removeMemberSpy,
  banMemberSpy,
  unbanMemberSpy,
} = vi.hoisted(() => ({
  toastSpy: vi.fn(),
  updateCircleTags: vi.fn(async (): Promise<void> => undefined),
  updateCircleDetails: vi.fn(async (): Promise<void> => undefined),
  updateCirclePrivacy: vi.fn(async (): Promise<void> => undefined),
  promoteSpy: vi.fn(async (): Promise<void> => undefined),
  makeObserverSpy: vi.fn(async (): Promise<void> => undefined),
  transferStewardshipSpy: vi.fn(async (): Promise<void> => undefined),
  approveJoinRequestSpy: vi.fn(async (): Promise<void> => undefined),
  fetchAdminsSpy: vi.fn(async () => ({ admins: [], viewerRole: null, viewerCapabilities: null })),
  fetchBansSpy: vi.fn(async (): Promise<SharedCircleBan[]> => []),
  fetchModerationAuditSpy: vi.fn(async (): Promise<SharedCircleModerationEvent[]> => []),
  declineMemberSpy: vi.fn(async (): Promise<void> => undefined),
  removeMemberSpy: vi.fn(async (): Promise<void> => undefined),
  banMemberSpy: vi.fn(async (): Promise<void> => undefined),
  unbanMemberSpy: vi.fn(async (): Promise<void> => undefined),
}));

// Radix portals need layout primitives happy-dom does not provide, so the sheet
// is replaced with a stand-in that still honours open/close: clicking the trigger
// calls onOpenChange(true), which is what gates the member-directory fetch.
vi.mock("@/components/ui/sheet", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  const SheetContext = React.createContext<() => void>(() => undefined);
  const Pass = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  const Sheet = ({
    children,
    onOpenChange,
  }: {
    children?: React.ReactNode;
    onOpenChange?: (open: boolean) => void;
  }) => (
    <SheetContext.Provider value={() => onOpenChange?.(true)}>{children}</SheetContext.Provider>
  );
  const SheetTrigger = ({ children }: { children?: React.ReactNode }) => {
    const open = React.useContext(SheetContext);
    return <span onClick={open}>{children}</span>;
  };
  return {
    Sheet,
    SheetContent: Pass,
    SheetHeader: Pass,
    SheetTitle: Pass,
    SheetDescription: Pass,
    SheetTrigger,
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

const state: { communities: Community[]; shared: boolean; members: unknown[] } = {
  communities: [community],
  shared: false,
  members: [],
};

const sharedMembers = [
  {
    username: "isaac",
    displayName: "Isaac Aura",
    role: "steward",
    membershipStatus: "active",
    joinedAt: 0,
  },
  {
    username: "joy",
    displayName: "Joy W.",
    role: "curator",
    membershipStatus: "active",
    joinedAt: 0,
  },
  {
    username: "sam",
    displayName: "Sam Otieno",
    role: "contributor",
    membershipStatus: "active",
    joinedAt: 0,
  },
  {
    username: "newbie",
    displayName: "New Person",
    role: "contributor",
    membershipStatus: "pending",
    joinedAt: 0,
  },
];

const fetchMembersSpy = vi.fn(async () => state.members);

vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({
    communities: state.communities,
    isShared: state.shared,
    updateCharter: vi.fn(async () => undefined),
    updateCircleDetails,
    updateCircleTags,
    updateCirclePrivacy,
    transferStewardship: transferStewardshipSpy,
    promoteToCurator: promoteSpy,
    demoteToContributor: vi.fn(async () => undefined),
    makeObserver: makeObserverSpy,
    approveJoinRequest: approveJoinRequestSpy,
    declineMemberRequest: declineMemberSpy,
    removeMember: removeMemberSpy,
    banMember: banMemberSpy,
    unbanMember: unbanMemberSpy,
    fetchMembers: fetchMembersSpy,
    fetchAdmins: fetchAdminsSpy,
    fetchBans: fetchBansSpy,
    fetchModerationAudit: fetchModerationAuditSpy,
    bootstrapOwner: vi.fn(async () => undefined),
    assignAdmin: vi.fn(async () => undefined),
    revokeAdmin: vi.fn(async () => undefined),
    transferOwner: vi.fn(async () => undefined),
  }),
}));

import { CircleRootAdmin } from "./CircleRootAdmin";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // Unmount the previous render: document-level queries would otherwise hit
  // triggers and tabs left behind by earlier tests.
  if (root) act(() => root.unmount());
  document.body.innerHTML = "";
  toastSpy.mockClear();
  updateCircleTags.mockClear();
  updateCircleDetails.mockClear();
  updateCirclePrivacy.mockClear();
  promoteSpy.mockClear();
  makeObserverSpy.mockClear();
  transferStewardshipSpy.mockClear();
  approveJoinRequestSpy.mockClear();
  fetchMembersSpy.mockClear();
  fetchAdminsSpy.mockClear();
  fetchBansSpy.mockClear();
  fetchModerationAuditSpy.mockClear();
  declineMemberSpy.mockClear();
  removeMemberSpy.mockClear();
  banMemberSpy.mockClear();
  unbanMemberSpy.mockClear();
  state.communities = [community];
  state.shared = false;
  state.members = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

async function mount() {
  act(() => {
    root.render(<CircleRootAdmin communityId="circle-1" communityName="AI Safety" />);
  });
  // Open the sheet through its trigger, so the member-directory fetch runs.
  const trigger = Array.from(document.querySelectorAll("button")).find((candidate) =>
    /^Circle (settings|info)$/.test(candidate.textContent?.trim() ?? ""),
  );
  if (!trigger) throw new Error("No Circle sheet trigger");
  await act(async () => {
    trigger.click();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Radix tabs activate on pointer-down, so plain .click() is not enough. */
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

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`No button containing ${text}`);
  return button as HTMLButtonElement;
}

describe("Circle admin tabs", () => {
  it("switches panels and states that badges are not admin-assignable", async () => {
    await mount();
    clickTab("Badges");
    expect(document.body.textContent).toContain(
      "Badges come from MindSpool, not from Circle admins",
    );
    expect(document.body.textContent).toContain("cannot mint, grant or revoke them here");
  });

  it("enforces the curated 2-tag cap in the tag editor", async () => {
    await mount();
    clickTab("Tags");
    act(() => buttonByText("#research").click());
    act(() => buttonByText("#art").click());
    expect(document.body.textContent).toContain("Remove a tag first");
    const toggles = Array.from(container.querySelectorAll("button[aria-pressed]"));
    expect(toggles.filter((toggle) => toggle.getAttribute("aria-pressed") === "true")).toHaveLength(
      2,
    );
  });

  it("saves the selected tags through the hook", async () => {
    await mount();
    clickTab("Tags");
    act(() => buttonByText("#research").click());
    await act(async () => {
      buttonByText("Save tags").click();
    });
    expect(updateCircleTags).toHaveBeenCalledWith({
      communityId: "circle-1",
      tags: ["ai", "research"],
    });
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Tags saved" }));
  });

  it("lets a steward edit tags on a shared Circle through the same editor", async () => {
    state.shared = true;
    await mount();
    clickTab("Tags");
    expect(document.querySelectorAll("button[aria-pressed]").length).toBeGreaterThan(0);
    act(() => buttonByText("#research").click());
    await act(async () => {
      buttonByText("Save tags").click();
    });
    expect(updateCircleTags).toHaveBeenCalledWith({
      communityId: "circle-1",
      tags: ["ai", "research"],
    });
  });

  it("changes who can join without offering invite-only", async () => {
    await mount();
    clickTab("Circle settings");
    const radios = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[name="circle-privacy"]'),
    );
    expect(radios.map((radio) => radio.value)).toEqual(["public", "restricted"]);
    expect(document.body.textContent).toContain("Invite-only is not offered");

    act(() => radios[1].click());
    await act(async () => {
      buttonByText("Save privacy").click();
    });
    expect(updateCirclePrivacy).toHaveBeenCalledWith({
      communityId: "circle-1",
      privacy: "restricted",
    });
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Who can join updated" }),
    );
  });

  it("locks settings for a curator but keeps Admin tools usable", async () => {
    state.communities = [{ ...community, role: "curator" }];
    state.shared = false;
    await mount();
    clickTab("Circle settings");
    expect(document.body.textContent).toContain(
      "Only the Circle steward can change these settings",
    );
    clickTab("Admin tools");
    expect(document.body.textContent).toContain("To review");
    expect(document.body.textContent).toContain("Needs the shared Circle service");
  });

  it("labels members by role and excludes pending requests from the member list", async () => {
    state.shared = true;
    state.members = sharedMembers;
    await mount();
    clickTab("Members");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Joy W.");
    expect(text).toContain("@joy");
    expect(text).toContain("Curator");
    expect(text).toContain("Contributor");
    // Pending requests are in the review section, not the member list.
    expect(text).toContain("Join requests");
    expect(text).toContain("New Person");
    // The steward row cannot be demoted through the role menu.
    expect(document.querySelector('select[aria-label="Role for @isaac"]')).toBeNull();
    expect(document.querySelector('select[aria-label="Role for @sam"]')).not.toBeNull();
  });

  it("shows real counters on Admin tools and refuses to invent the rest", async () => {
    state.shared = true;
    state.members = sharedMembers;
    await mount();
    clickTab("Admin tools");
    const text = document.body.textContent ?? "";
    expect(text).toContain("To review");
    expect(text).toContain("Join requests");
    expect(text).toContain("1"); // one pending request
    expect(text).toContain("Reported content");
    expect(text).toContain("would be invented");
  });

  it("lets curators review requests but does not grant member moderation", async () => {
    state.shared = true;
    state.communities = [{ ...community, role: "curator" }];
    state.members = sharedMembers;
    await mount();
    clickTab("Members");

    expect(document.body.textContent).toContain("Join requests");
    expect(document.querySelector('button[aria-label="Remove @sam from Circle"]')).toBeNull();
    expect(document.querySelector('button[aria-label="Ban @sam from Circle"]')).toBeNull();
    expect(fetchBansSpy).not.toHaveBeenCalled();
    expect(fetchModerationAuditSpy).not.toHaveBeenCalled();
    expect(buttonByText("Decline")).not.toBeNull();
  });

  it("supports decline, remove, ban and unban actions with refreshed audit data", async () => {
    state.shared = true;
    state.members = sharedMembers;
    fetchBansSpy.mockResolvedValue([{
      username: "banned",
      displayName: "Banned Person",
      reasonCode: "spam",
      createdAt: 1,
      expiresAt: null,
      createdByUsername: "isaac",
    }]);
    fetchModerationAuditSpy.mockResolvedValue([{
      id: "event-1",
      actorUsername: "isaac",
      targetUsername: "sam",
      action: "member_removed",
      reasonCode: "spam",
      metadata: {},
      createdAt: 1,
    }]);
    const originalConfirm = Object.getOwnPropertyDescriptor(window, "confirm");
    Object.defineProperty(window, "confirm", {
      configurable: true,
      writable: true,
      value: vi.fn(() => true),
    });
    await mount();
    clickTab("Members");
    expect(document.body.textContent).toContain("Banned Person");
    expect(document.body.textContent).toContain("Recent moderation activity");

    await act(async () => {
      buttonByText("Decline").click();
    });
    expect(declineMemberSpy).toHaveBeenCalledWith("circle-1", "newbie");

    const remove = document.querySelector('button[aria-label="Remove @sam from Circle"]') as HTMLButtonElement;
    const ban = document.querySelector('button[aria-label="Ban @sam from Circle"]') as HTMLButtonElement;
    expect(remove).not.toBeNull();
    expect(ban).not.toBeNull();
    await act(async () => { remove.click(); });
    await act(async () => { ban.click(); });
    await act(async () => { buttonByText("Unban").click(); });
    expect(removeMemberSpy).toHaveBeenCalledWith("circle-1", "sam", "other");
    expect(banMemberSpy).toHaveBeenCalledWith("circle-1", "sam", "other", 7);
    expect(unbanMemberSpy).toHaveBeenCalledWith("circle-1", "banned");
    if (originalConfirm) Object.defineProperty(window, "confirm", originalConfirm);
    else Reflect.deleteProperty(window, "confirm");
  });

  it("changes a member's role from their labelled row", async () => {
    state.shared = true;
    state.members = sharedMembers;
    await mount();
    clickTab("Members");
    const select = document.querySelector(
      'select[aria-label="Role for @sam"]',
    ) as HTMLSelectElement;
    await act(async () => {
      select.value = "observer";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(promoteSpy).not.toHaveBeenCalled();
    expect(makeObserverSpy).toHaveBeenCalledWith("circle-1", "sam");
  });

  it("saves basic info through the details mutation", async () => {
    await mount();
    clickTab("Circle settings");
    const nameInput = document.querySelector("#circle-name") as HTMLInputElement;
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

  it("blocks duplicate submissions and exposes disabled + aria-busy while mutations are in flight (M-1)", async () => {
    let resolveTags!: () => void;
    updateCircleTags.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveTags = resolve; }),
    );
    await mount();
    clickTab("Tags");
    const saveButton = buttonByText("Save tags");

    act(() => {
      saveButton.click();
      saveButton.click();
    });
    expect(updateCircleTags).toHaveBeenCalledTimes(1);
    expect(saveButton.disabled).toBe(true);
    expect(saveButton.getAttribute("aria-busy")).toBe("true");
    expect(saveButton.textContent).toContain("Saving…");

    await act(async () => {
      resolveTags();
      await Promise.resolve();
    });
    expect(saveButton.disabled).toBe(false);
    expect(saveButton.getAttribute("aria-busy")).toBeNull();
    expect(saveButton.textContent).toContain("Save tags");
  });

  it("disables member moderation and join-request buttons while a member mutation is pending (M-1)", async () => {
    state.shared = true;
    state.members = sharedMembers;
    let resolveApprove!: () => void;
    approveJoinRequestSpy.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveApprove = resolve; }),
    );

    await mount();
    clickTab("Members");
    const approveBtn = buttonByText("Approve");
    const declineBtn = buttonByText("Decline");
    const removeBtn = document.querySelector('button[aria-label="Remove @sam from Circle"]') as HTMLButtonElement;

    act(() => {
      approveBtn.click();
      approveBtn.click();
      declineBtn.click();
    });
    expect(approveJoinRequestSpy).toHaveBeenCalledTimes(1);
    expect(declineMemberSpy).not.toHaveBeenCalled();
    expect(approveBtn.disabled).toBe(true);
    expect(approveBtn.getAttribute("aria-busy")).toBe("true");
    expect(declineBtn.disabled).toBe(true);
    expect(removeBtn.disabled).toBe(true);

    await act(async () => {
      resolveApprove();
      await Promise.resolve();
    });
    expect(approveBtn.disabled).toBe(false);
    expect(declineBtn.disabled).toBe(false);
    expect(removeBtn.disabled).toBe(false);
  });

  it("requires confirmation before transferring stewardship", async () => {
    state.shared = true;
    state.members = sharedMembers;
    const originalConfirm = Object.getOwnPropertyDescriptor(window, "confirm");
    const confirmMock = vi.fn(() => false);
    Object.defineProperty(window, "confirm", {
      configurable: true,
      writable: true,
      value: confirmMock,
    });

    try {
      await mount();
      clickTab("Members");
      const select = document.querySelector(
        'select[aria-label="Role for @sam"]',
      ) as HTMLSelectElement;
      await act(async () => {
        select.value = "steward";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(confirmMock).toHaveBeenCalledTimes(1);
      expect(transferStewardshipSpy).not.toHaveBeenCalled();

      confirmMock.mockReturnValueOnce(true);
      await act(async () => {
        select.value = "steward";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(transferStewardshipSpy).toHaveBeenCalledWith("circle-1", "sam");
    } finally {
      if (originalConfirm) Object.defineProperty(window, "confirm", originalConfirm);
      else Reflect.deleteProperty(window, "confirm");
    }
  });

  it("locks Circle settings and Tags tabs for a shared curator without management privileges", async () => {
    state.shared = true;
    state.communities = [{ ...community, role: "curator" }];
    state.members = sharedMembers;
    await mount();
    clickTab("Circle settings");
    expect(document.body.textContent).toContain("Only the Circle steward can change these settings");
    expect(container.querySelectorAll("button").length).toBeGreaterThan(0);
    expect([...container.querySelectorAll("button")].some((b) => b.textContent?.includes("Save basic info"))).toBe(false);
    expect([...container.querySelectorAll("button")].some((b) => b.textContent?.includes("Save Charter"))).toBe(false);
    clickTab("Tags");
    expect(document.body.textContent).toContain("Only the Circle steward can change tags");
    expect([...container.querySelectorAll("button")].some((b) => b.textContent?.includes("Save tags"))).toBe(false);
    expect(updateCircleTags).not.toHaveBeenCalled();
    expect(updateCircleDetails).not.toHaveBeenCalled();
    expect(updateCirclePrivacy).not.toHaveBeenCalled();
  });
});
