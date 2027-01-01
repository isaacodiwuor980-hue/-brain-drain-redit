import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Source guards for the Circles list. The Circle itself is now a page
 * (`pages/CirclePage.tsx`, covered by `circle-page-structure.test.ts`); this file
 * pins the list-side contracts that are easy to break silently: cards open the
 * Circle page, the legacy `?circle=` address forwards there, leaving happens
 * through one handler, and the "Your Circles" pills no longer nest buttons.
 */

const source = readFileSync(new URL("./CommunityPage.tsx", import.meta.url), "utf8");

describe("Circles list surface", () => {
  it("opens a Circle on its own page", () => {
    expect(source).toContain("const openCircle = (circleId: string) =>");
    expect(source).toContain("setLocation(`/circles/${encodeURIComponent(circleId)}`)");
    expect(source).toContain("onClick={() => openCircle(community.id)}");
    expect(source).toContain("onClick={() => openCircle(c.id)}");
  });

  it("forwards the older ?circle= address to the same page", () => {
    expect(source).toContain('routeParams.get("circle")');
    expect(source).toContain("if (deepLinkedCircle) setLocation(");
  });

  it("leaves a Circle through one handler", () => {
    const leaves = source.match(/leaveCommunity\(/g) ?? [];
    // The card's membership button plus the shared leave handler.
    expect(leaves.length).toBe(2);
    expect(source).toContain("const handleLeaveCircle =");
  });

  it("does not nest buttons inside the Your Circles pills", () => {
    expect(source).not.toContain('role="button"');
    expect(source).toContain("aria-label={`Leave ${c.name}`}");
  });

  it("shows privacy and member count on the Circle card", () => {
    expect(source).toContain('? "Approval required"');
    expect(source).toContain('{community.memberCount.toLocaleString()} {community.memberCount === 1 ? "member" : "members"}');
    expect(source).toContain("community.coverImage ?? community.image");
  });
});
