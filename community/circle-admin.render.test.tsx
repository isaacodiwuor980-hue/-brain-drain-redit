import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import type { Community } from "@/lib/types";

/**
 * The Circle admin restructure (Phase 4) is a gating contract: the reference
 * group IA, rendered only for the roles that can use each tab, with a written
 * reason everywhere the product has no server path. Radix Sheet/Tabs portals
 * render nothing on the server, so both are replaced with plain elements and
 * the assertions stay on our own copy.
 */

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

vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TabsList: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TabsTrigger: ({ children, value }: { children?: ReactNode; value: string }) => (
    <button type="button" data-tab={value}>
      {children}
    </button>
  ),
  TabsContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const community: Community = {
  id: "circle-1",
  name: "AI Safety",
  description: "Alignment reading group.",
  memberCount: 12,
  active: true,
  joinStatus: "member",
  role: "steward",
  privacy: "restricted",
  category: "Research",
  tags: ["ai", "research"],
  charter: { mission: "Make alignment legible.", scope: "Papers only." },
};

const state: { communities: Community[]; shared: boolean } = {
  communities: [community],
  shared: false,
};

vi.mock("@/hooks/use-communities", () => ({
  useCommunities: () => ({
    communities: state.communities,
    isShared: state.shared,
    updateCharter: vi.fn(),
    updateCircleDetails: vi.fn(),
    updateCircleTags: vi.fn(),
    transferStewardship: vi.fn(),
    promoteToCurator: vi.fn(),
    demoteToContributor: vi.fn(),
    makeObserver: vi.fn(),
    approveJoinRequest: vi.fn(),
    fetchMembers: vi.fn(async () => []),
  }),
}));

import { CircleRootAdmin } from "./CircleRootAdmin";

function render() {
  return renderToStaticMarkup(<CircleRootAdmin communityId="circle-1" communityName="AI Safety" />);
}

function asRole(role: Community["role"]) {
  state.shared = false;
  state.communities = [{ ...community, role }];
}

describe("Circle admin", () => {
  it("shows a steward of a device-only Circle just the sections that work", () => {
    asRole("steward");
    const html = render();
    for (const tab of ["Circle info", "Rules", "Auto-moderator", "Circle settings", "Tags"]) {
      expect(html, `missing tab ${tab}`).toContain(tab);
    }
    for (const gone of ["Admin tools", "Badges", "Add features"]) expect(html).not.toContain(gone);
  });

  it("shows the separate administration workspace for a shared Circle steward", () => {
    asRole("steward");
    state.shared = true;
    const html = render();
    expect(html).toContain("Administration");
    expect(html).toContain("Administration");
  });

  it("describes membership in plain language instead of an unexplained icon", () => {
    asRole("steward");
    const html = render();
    expect(html).toContain("Approval required");
    expect(html).toContain("A steward or curator approves each request");
    expect(html).toContain("12 members");
    // Group-page header: role is labelled in the product's own vocabulary.
    expect(html).toContain("You are steward");
    expect(html).toContain("Steward");
  });

  it("shows the Circle's charter, tags and member row on the info panel", () => {
    asRole("steward");
    const html = render();
    expect(html).toContain("Make alignment legible.");
    expect(html).toContain("#ai");
    expect(html).toContain("Copy Circle link");
  });

  it("lists only actions that work on the info panel", () => {
    asRole("steward");
    const html = render();
    expect(html).toContain("Change cover photo");
    expect(html).not.toContain("Activity log");
    expect(html).not.toContain("Circle status");
  });

  it("gives a plain member the rules and no management sections", () => {
    asRole("contributor");
    const html = render();
    expect(html).toContain("Circle info");
    expect(html).toContain("Rules");
    expect(html).not.toContain("Auto-moderator");
    expect(html).not.toContain("Circle settings");
  });

  it("makes a non-member's status explicit and hides the member list", () => {
    state.communities = [{ ...community, role: undefined, joinStatus: "not_member" }];
    const html = render();
    expect(html).toContain("You are not a member");
    expect(html).not.toContain("Admin tools");
  });
});
