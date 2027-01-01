import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Structural guards for the Circle page. They pin the group-page grammar (cover,
 * avatar, tab strip, People/About panels) and the honesty rules (Files states its
 * gap, a device-only Circle never shows role labels, no fabricated counters).
 */

const page = readFileSync(new URL("./CirclePage.tsx", import.meta.url), "utf8");
const list = readFileSync(new URL("./CommunityPage.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");

describe("Circle page structure", () => {
  it("is a real route, not a modal", () => {
    expect(app).toContain('<Route path="/circles/:id" component={CirclePage} />');
    expect(page).toContain("useParams<{ id: string }>()");
    expect(page).not.toContain("SheetContent");
  });

  it("opens with the group header: cover, overlapping avatar, name, privacy · members", () => {
    expect(page).toContain("community.coverImage || community.image");
    expect(page).toContain("h-24 w-24");
    expect(page).toContain(`{community.memberCount.toLocaleString()} {community.memberCount === 1 ? "member" : "members"}`);
    expect(page).toContain("{privacy.label}");
  });

  it("derives its tab strip from the shared tab list", () => {
    expect(page).toContain("CIRCLE_PAGE_TABS.map");
    expect(page).toContain('role="tab"');
    expect(page).toContain("aria-selected={selected}");
    expect(page).toContain("not available");
  });

  it("uses the one member list for shared Circles, names for local ones", () => {
    expect(page).toContain("<CircleMemberList");
    expect(page).toContain("CIRCLE_LOCAL_PEOPLE_NOTICE");
    expect(page).toContain("CIRCLE_SHARED_PEOPLE_NOTICE");
    expect(page).toContain("Role not recorded");
    // Role controls exist only for the steward of a shared Circle.
    expect(page).toContain('canChangeRoles={role === "steward"}');
  });

  it("says why files, events, photos and the activity log are missing", () => {
    expect(page).toContain("CIRCLE_PAGE_UNAVAILABLE.map");
    expect(page).toContain("circleFilesUnavailable()");
    expect(page).toContain("Not available");
  });

  it("keeps the member and participation actions on the real hooks", () => {
    expect(page).toContain("<MembershipButton");
    expect(page).toContain("<CircleOverflowMenu");
    expect(page).toContain("isMember={Boolean(isMember)}");
    expect(page).toContain("addCheckin({");
    expect(page).toContain("addLibraryEntry(");
  });

  it("does not print an invented counter or a fake percentage", () => {
    expect(page).not.toMatch(/\d+%/);
    expect(page).not.toContain("Orbits resolved");
    expect(page).not.toContain("engagement");
  });

  it("is reachable from the Circles list and from old ?circle= links", () => {
    expect(list).toContain("setLocation(`/circles/${encodeURIComponent(circleId)}`)");
    expect(list).toContain('routeParams.get("circle")');
    expect(list).not.toContain("<CircleRootAdmin");
  });
});
