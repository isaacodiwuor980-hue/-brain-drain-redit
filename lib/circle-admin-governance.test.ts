import { describe, expect, it } from "vitest";
import {
  canManageCircleAdminMember,
  canManageCircleAdminRole,
  hasCircleAdminCapability,
  resolveCircleAdminPermissions,
} from "./circle-admin-governance";

describe("separate Circle administration governance", () => {
  it("does not conflate Circle membership roles with administrative roles", () => {
    expect(resolveCircleAdminPermissions("owner")).toEqual({
      membership_approval: true,
      role_assignment: true,
      content_moderation: true,
    });
  });

  it("keeps Owner and Co-Owner governance capabilities non-revocable by toggles", () => {
    expect(resolveCircleAdminPermissions("owner", {
      membership_approval: false,
      role_assignment: false,
      content_moderation: false,
    })).toEqual({
      membership_approval: true,
      role_assignment: true,
      content_moderation: true,
    });
    expect(resolveCircleAdminPermissions("co_owner", {
      membership_approval: false,
    }).membership_approval).toBe(true);
  });

  it("uses conservative defaults for Admin and Moderator capabilities", () => {
    expect(resolveCircleAdminPermissions("admin")).toEqual({
      membership_approval: true,
      role_assignment: false,
      content_moderation: true,
    });
    expect(resolveCircleAdminPermissions("moderator")).toEqual({
      membership_approval: false,
      role_assignment: false,
      content_moderation: true,
    });
  });

  it("allows permission toggles only to change the effective lower-tier capability set", () => {
    expect(hasCircleAdminCapability("moderator", "membership_approval")).toBe(false);
    expect(hasCircleAdminCapability("moderator", "membership_approval", {
      membership_approval: true,
    })).toBe(true);
    expect(hasCircleAdminCapability("admin", "role_assignment", {
      role_assignment: true,
    })).toBe(true);
  });

  it("prevents every role from assigning or revoking the Owner role", () => {
    for (const actorRole of ["owner", "co_owner", "admin", "moderator"] as const) {
      expect(canManageCircleAdminRole({
        actorRole,
        targetRole: "owner",
        action: "revoke",
      })).toBe(false);
    }
  });

  it("lets Owner manage Co-Owners, Admins and Moderators within badge rules", () => {
    expect(canManageCircleAdminRole({
      actorRole: "owner", targetRole: "co_owner", action: "assign",
    })).toBe(true);
    expect(canManageCircleAdminRole({
      actorRole: "owner", targetRole: "admin", action: "assign",
    })).toBe(false);
    expect(canManageCircleAdminRole({
      actorRole: "owner", targetRole: "admin", action: "assign",
      targetHasQualifyingBadge: true,
    })).toBe(true);
    expect(canManageCircleAdminRole({
      actorRole: "owner", targetRole: "moderator", action: "assign",
    })).toBe(true);
  });

  it("limits Co-Owner management to Admins and Moderators", () => {
    expect(canManageCircleAdminRole({
      actorRole: "co_owner", targetRole: "admin", action: "assign",
      targetHasQualifyingBadge: true,
    })).toBe(true);
    expect(canManageCircleAdminRole({
      actorRole: "co_owner", targetRole: "moderator", action: "revoke",
    })).toBe(true);
    expect(canManageCircleAdminRole({
      actorRole: "co_owner", targetRole: "co_owner", action: "revoke",
    })).toBe(false);
  });

  it("does not allow Admins or Moderators to assign administrative roles", () => {
    for (const actorRole of ["admin", "moderator"] as const) {
      expect(canManageCircleAdminRole({
        actorRole, targetRole: "moderator", action: "assign",
      })).toBe(false);
    }
  });

  it("enforces the role hierarchy when managing members", () => {
    expect(canManageCircleAdminMember("owner", "co_owner")).toBe(true);
    expect(canManageCircleAdminMember("co_owner", "admin")).toBe(true);
    expect(canManageCircleAdminMember("co_owner", "co_owner")).toBe(false);
    expect(canManageCircleAdminMember("admin", "moderator")).toBe(false);
    expect(canManageCircleAdminMember("moderator", "admin")).toBe(false);
    expect(canManageCircleAdminMember("owner", "owner")).toBe(false);
  });
});
