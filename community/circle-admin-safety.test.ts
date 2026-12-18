import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Circle steward workspace", () => {
  const source = readFileSync(new URL("./CircleRootAdmin.tsx", import.meta.url), "utf8");

  it("does not display fabricated relay metrics or contributor identities", () => {
    expect(source).not.toContain("87%");
    expect(source).not.toContain("92%");
    expect(source).not.toContain("142 orbits resolved");
    expect(source).not.toContain("98 orbits resolved");
  });

  it("does not claim unsupported admin controls were saved", () => {
    expect(source).not.toContain("Settings Updated");
    expect(source).not.toContain("Rules Saved");
    expect(source).not.toContain("General Settings");
    expect(source).toContain("not persisted or enforced");
    expect(source).toContain("server-enforced review workflows");
  });

  it("keeps shared member administration and the Charter path", () => {
    expect(source).toContain("Shared Circles are disabled in this build");
    expect(source).toContain("Save Charter");
    expect(source).toContain("fetchMembers(communityId)");
  });

  it("derives tabs from one gating function instead of ad-hoc role checks", () => {
    expect(source).toContain("circleAdminTabs(");
    expect(source).not.toContain("General Settings");
    // Badges must never look admin-assignable.
    expect(source).toContain("mint, grant or revoke them here");
  });

  it("refuses to fake Circle writes the server cannot store", () => {
    const hooks = readFileSync(new URL("../hooks/use-communities.ts", import.meta.url), "utf8");
    expect(hooks).toContain("Shared Circle details can't be edited yet");
    expect(hooks).toContain("Shared Circle tags can't be edited yet");
    expect(hooks).toContain("Only the Circle steward can change tags.");
  });

  it("uses the same curated tag taxonomy when creating a Circle", () => {
    const createDialog = readFileSync(
      new URL("./CreateCircleDialog.tsx", import.meta.url),
      "utf8",
    );
    // The free-text field let a new Circle carry tags the editor would drop.
    expect(createDialog).not.toContain("Tags (comma separated)");
    expect(createDialog).toContain("CURATED_CIRCLE_TAGS");
    expect(createDialog).toContain("normaliseCircleTags");
    expect(createDialog).toContain("toggleCircleTag");
  });

  it("keeps the missing server endpoints documented as a proposal, not applied", () => {
    const proposal = readFileSync(
      new URL("../supabase/proposals/circle_admin_v1.sql", import.meta.url),
      "utf8",
    );
    expect(proposal).toContain("PROPOSAL ONLY");
    expect(proposal).toContain("update_community_details_v1");
    expect(proposal).toContain("update_community_tags_v1");
  });
});
