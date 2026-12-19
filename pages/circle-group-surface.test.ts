import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Source guards for the group-style Circle surface. These pin the contracts that
 * are easy to break silently: the copy-link address must be the same address the
 * page can reopen, the overflow menu must receive real membership state, and the
 * "Your Circles" pills must not nest interactive controls again.
 */

const source = readFileSync(new URL("./CommunityPage.tsx", import.meta.url), "utf8");

describe("group-style Circle surface", () => {
  it("reopens the Circle a copied link points at", () => {
    expect(source).toContain('routeParams.get("circle")');
    expect(source).toContain("/community?circle=${encodeURIComponent(circleId)}");
  });

  it("mounts the Circle menu with membership-aware actions", () => {
    expect(source).toContain("<CircleOverflowMenu");
    expect(source).toContain('isMember={activeComm.joinStatus === "member"}');
    expect(source).toContain("onCopyLink={() => void copyCircleLink(activeComm)}");
  });

  it("leaves a Circle through one path, not two ad-hoc writes", () => {
    const leaves = source.match(/leaveCommunity\(/g) ?? [];
    // Exactly three: the card button, the detail button, and the menu handler.
    expect(leaves.length).toBe(3);
    expect(source).toContain("const handleLeaveCircle =");
  });

  it("does not nest buttons inside the Your Circles pills", () => {
    expect(source).not.toContain('role="button"');
    expect(source).toContain("aria-label={`Leave ${c.name}`}");
  });

  it("shows privacy and member count on the Circle card, not just an icon", () => {
    expect(source).toContain('? "Approval required"');
    expect(source).toContain("{community.memberCount.toLocaleString()} members");
    expect(source).toContain("community.coverImage ?? community.image");
  });
});
