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
    expect(source).toContain("Shared Circles are not switched on yet");
    expect(source).toContain("Save Charter");
    expect(source).toContain("fetchMembers(communityId)");
  });

  it("derives tabs from one gating function instead of ad-hoc role checks", () => {
    expect(source).toContain("circleAdminTabs(");
    expect(source).not.toContain("General Settings");
    // Placeholder panels were removed; rules and the auto-moderator are real.
    expect(source).not.toContain('activeTab === "features"');
    expect(source).toContain("<CircleAutoModerator");
  });

  it("routes shared Circle writes through the gated settings endpoint", () => {
    const hooks = readFileSync(new URL("../hooks/use-communities.ts", import.meta.url), "utf8");
    // Shared mode must call the API, not quietly write to IndexedDB.
    expect(hooks).toContain("updateSharedCommunitySettings");
    expect(hooks).toContain("await authToken()");
    expect(hooks).toContain("Only the Circle steward can change tags.");
    expect(hooks).toContain("Only the Circle steward can change who can join.");
  });

  it("keeps invite-only privacy behind independent server and database gates", () => {
    const hooks = readFileSync(new URL("../hooks/use-communities.ts", import.meta.url), "utf8");
    const route = readFileSync(
      new URL("../api-server/src/routes/communities.ts", import.meta.url),
      "utf8",
    );
    expect(hooks).toContain("validateCirclePrivacy");
    expect(hooks).toContain("env.features.sharedCircleInvitations");
    expect(route).toContain('privacy: z.enum(["public", "restricted", "private"]).optional()');
    expect(route).toContain("requirePrivateCircleInvitations");
    expect(route).toContain("CIRCLE_RELEASE_GATES.invitations");
    expect(route).toContain("shared_community_invitations_v1");
  });

  it("uses the same curated tag taxonomy when creating a Circle", () => {
    const createDialog = readFileSync(new URL("./CreateCircleDialog.tsx", import.meta.url), "utf8");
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
    expect(proposal).toContain("update_community_admin_v1");
    // The endpoint the app calls must exist in the proposal, and nothing may be applied.
    const route = readFileSync(
      new URL("../api-server/src/routes/communities.ts", import.meta.url),
      "utf8",
    );
    expect(route).toContain('"update_community_admin_v1"');
    expect(proposal).not.toContain("CREATE POLICY");
  });
});
