import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SharedCircleMember } from "@/lib/api/communities";
import { CircleMemberList } from "./CircleMemberList";

/**
 * The labelled member list is the piece the group "People" page is built on.
 * These assertions pin the label vocabulary, the grouping order, the exclusion
 * of pending requests, and that role controls appear only when a caller passes
 * a handler (i.e. only for stewards on shared Circles).
 */

const members: SharedCircleMember[] = [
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
    username: "ada",
    displayName: "Ada M.",
    role: "observer",
    membershipStatus: "active",
    joinedAt: 0,
  },
  {
    username: "new",
    displayName: "New Person",
    role: "contributor",
    membershipStatus: "pending",
    joinedAt: 0,
  },
];

const render = (props: Partial<Parameters<typeof CircleMemberList>[0]> = {}) =>
  renderToStaticMarkup(<CircleMemberList members={members} {...props} />);

describe("labelled Circle member list", () => {
  it("groups members by role, highest authority first", () => {
    const html = render();
    const order = ["Stewards", "Curators", "Contributors", "Observers"].map((label) =>
      html.indexOf(label),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("labels each member with their role and handle", () => {
    const html = render();
    expect(html).toContain("Isaac Aura");
    expect(html).toContain("@joy");
    expect(html).toContain("@sam");
    expect(html).toContain("@ada");
  });

  it("states what each role can do instead of implying authority", () => {
    const html = render();
    expect(html).toContain("Admin: settings, roles, approvals");
    expect(html).toContain("Can approve join requests");
    expect(html).toContain("Read-only member");
  });

  it("keeps pending requests out of the member list", () => {
    const html = render();
    expect(html).not.toContain("New Person");
    expect(html).not.toContain("@new");
  });

  it("offers role controls only when a handler is supplied", () => {
    expect(render()).not.toContain('aria-label="Role for @sam"');
    const withControls = render({ canChangeRoles: true, onChangeRole: vi.fn() });
    expect(withControls).toContain('aria-label="Role for @sam"');
    // The steward is never demoted through their own row.
    expect(withControls).not.toContain('aria-label="Role for @isaac"');
  });

  it("renders a steward transfer option only when that handler exists", () => {
    const withoutTransfer = render({ canChangeRoles: true, onChangeRole: vi.fn() });
    expect(withoutTransfer).not.toContain("Make steward");
    const withTransfer = render({
      canChangeRoles: true,
      onChangeRole: vi.fn(),
      onTransferStewardship: vi.fn(),
    });
    expect(withTransfer).toContain("Make steward");
  });

  it("shows moderation actions only for active, unprotected members with capability", () => {
    const withoutCapability = render({ onRemoveMember: vi.fn(), onBanMember: vi.fn() });
    expect(withoutCapability).not.toContain('aria-label="Remove @sam from Circle"');
    expect(withoutCapability).not.toContain('aria-label="Ban @sam from Circle"');

    const withCapability = render({
      canModerateMembers: true,
      onRemoveMember: vi.fn(),
      onBanMember: vi.fn(),
    });
    expect(withCapability).toContain('aria-label="Remove @sam from Circle"');
    expect(withCapability).toContain('aria-label="Ban @sam from Circle"');
    expect(withCapability).not.toContain('aria-label="Remove @isaac from Circle"');

    const protectedAdmin = render({
      canModerateMembers: true,
      protectedUsernames: ["sam"],
      onRemoveMember: vi.fn(),
      onBanMember: vi.fn(),
    });
    expect(protectedAdmin).not.toContain('aria-label="Remove @sam from Circle"');
  });

  it("shows the supplied empty message when there is nobody to list", () => {
    const html = renderToStaticMarkup(
      <CircleMemberList members={[members[4]]} emptyMessage="Nobody has joined this Circle yet." />,
    );
    expect(html).toContain("Nobody has joined this Circle yet.");
    expect(html).not.toContain("Stewards");
  });
});
