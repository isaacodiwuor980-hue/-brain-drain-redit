import { readFileSync } from "node:fs";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  ACHIEVEMENT_BADGE_AUTHORITY_IS_ALWAYS_FALSE,
  BADGE_ADMIN_ASSIGNABLE_IS_ALWAYS_FALSE,
  BADGE_AUTHORITY,
  BADGE_AUTHORITY_IS_ALWAYS_FALSE,
  BADGE_NOT_ASSIGNABLE_LABEL,
  CIRCLE_BADGE_AUTHORITY_NOTE,
  CIRCLE_BADGE_TAB_DESCRIPTION,
  VERIFICATION_BADGE_AUTHORITY_IS_ALWAYS_FALSE,
} from "./badge-authority";
import { circleAdminTabs, rolePresentation } from "./circle-admin";
import { circleRole } from "./circle-admin";

/**
 * Blueprint §4.4 — badge/role ambiguity.
 *
 * Facebook renders Admin/Moderator toggles beside invented member badges. Our
 * rail is that a badge is `authority: false` in the type system and in the one
 * runtime policy value, and that role enforcement never consults a badge.
 */

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

/** Identifiers (not comments/strings) whose name mentions "badge". */
function badgeIdentifiers(source: string, fileName: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && /badge/i.test(node.text)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("badge authority policy", () => {
  it("is false in both dimensions and frozen", () => {
    expect(BADGE_AUTHORITY.authority).toBe(false);
    expect(BADGE_AUTHORITY.adminAssignable).toBe(false);
    expect(Object.isFrozen(BADGE_AUTHORITY)).toBe(true);
  });

  it("pins the literal false in the compile-time anchors", () => {
    // Each anchor is typed `StaysFalse<T>`; these are the runtime half of the
    // rail and fail the unit run if a value is flipped even without recompiling.
    expect(BADGE_AUTHORITY_IS_ALWAYS_FALSE).toBe(true);
    expect(BADGE_ADMIN_ASSIGNABLE_IS_ALWAYS_FALSE).toBe(true);
    expect(VERIFICATION_BADGE_AUTHORITY_IS_ALWAYS_FALSE).toBe(true);
    expect(ACHIEVEMENT_BADGE_AUTHORITY_IS_ALWAYS_FALSE).toBe(true);
  });

  it("declares the literal authority: false on both badge models", () => {
    const types = read("./types.ts");
    expect(types).toContain("export interface VerificationBadge");
    expect(types).toMatch(
      /export interface VerificationBadge \{[\s\S]*?authority: false;[\s\S]*?\n\}/,
    );
    const extensionTypes = read("./extension-types.ts");
    expect(extensionTypes).toMatch(
      /export interface AchievementBadge \{[\s\S]*?authority: false;[\s\S]*?\n\}/,
    );
  });

  it("exposes one vocabulary the Circle surfaces all share", () => {
    expect(BADGE_NOT_ASSIGNABLE_LABEL).toBe("Not assignable");
    expect(CIRCLE_BADGE_AUTHORITY_NOTE).toBe(
      "Badges come from MindSpool, not from Circle admins.",
    );
    expect(CIRCLE_BADGE_TAB_DESCRIPTION).toBe(
      "Badges are awarded by MindSpool, not assigned by admins.",
    );
  });
});

describe("badges never appear in role enforcement", () => {
  it("attaches the authority policy to the Badges tab only", () => {
    const tabs = circleAdminTabs({ role: "steward", isShared: true });
    const badges = tabs.find((tab) => tab.id === "badges");
    expect(badges?.badgeAuthority).toBe(BADGE_AUTHORITY);
    expect(badges?.description).toBe(CIRCLE_BADGE_TAB_DESCRIPTION);
    for (const tab of tabs) {
      if (tab.id === "badges") continue;
      expect(tab.badgeAuthority).toBeUndefined();
    }
  });

  it("treats a badge-like or unknown role string as no authority at all", () => {
    // Stored garbage or a badge name must not be promoted into admin access.
    const forged = circleRole({ role: "top voice", joinStatus: "member" });
    const tabs = circleAdminTabs({ role: forged, isShared: false });
    expect(tabs.map((tab) => tab.id)).toEqual(["info", "members", "badges", "features"]);
    expect(rolePresentation("top voice").label).toBe("Member");
    expect(rolePresentation("admin").capability).toBe("Role not recorded yet");
  });

  it("never reads a badge identifier in role logic or the Circle role API", () => {
    // Strip to identifier checks: comments here mention "badge" on purpose.
    expect(badgeIdentifiers(read("./room-logic.ts"), "room-logic.ts")).toEqual([]);
    expect(
      badgeIdentifiers(
        read("../api-server/src/routes/communities.ts"),
        "communities.ts",
      ),
    ).toEqual([]);
    // The role schema remains a closed enum of the one role vocabulary.
    const route = read("../api-server/src/routes/communities.ts");
    expect(route).toContain('role: z.enum(["curator", "contributor", "observer"])');
  });

  it("keeps the member-list role controls to role values only", () => {
    const memberList = read("../community/CircleMemberList.tsx");
    const optionValues = [...memberList.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
    expect(optionValues).toEqual(["curator", "contributor", "observer", "steward"]);
    // A badge is never offered as a role option.
    expect(memberList.toLowerCase()).not.toContain("badge option");
  });

  it("makes the badges panel state non-assignability and carry the typed policy", () => {
    const panel = read("../community/CircleRootAdmin.tsx");
    expect(panel).toContain("BADGE_NOT_ASSIGNABLE_LABEL");
    expect(panel).toContain("CIRCLE_BADGE_AUTHORITY_NOTE");
    expect(panel).toContain("cannot mint, grant or revoke them here");
    // The rendered panel reads the policy from the tab derivation, not a
    // second literal, so the authority flag cannot drift from the derivation.
    expect(panel).toContain("activeTabMeta.badgeAuthority?.authority === false");
  });

  it("keeps badge copy off the self-assignment path in the profile editor", () => {
    const editor = read("../profile/EditProfileModal.tsx");
    expect(editor).toContain("Badges are awarded automatically");
    expect(editor).toContain("self-assigned here");
  });
});
