/**
 * Separate Circle administration governance.
 *
 * These roles are intentionally independent from community_members.role.
 * Circle membership roles (steward/curator/contributor/observer) continue to
 * govern existing collaboration behaviour. This module is a pure policy layer;
 * server-side enforcement must mirror it before any UI action is enabled.
 */

export const CIRCLE_ADMIN_ROLES = ["owner", "co_owner", "admin", "moderator"] as const;
export type CircleAdminRole = (typeof CIRCLE_ADMIN_ROLES)[number];

export const CIRCLE_ADMIN_CAPABILITIES = [
  "membership_approval",
  "role_assignment",
  "content_moderation",
] as const;
export type CircleAdminCapability = (typeof CIRCLE_ADMIN_CAPABILITIES)[number];

export type CircleAdminPermissionSet = Record<CircleAdminCapability, boolean>;
export type CircleAdminPermissionOverrides = Partial<CircleAdminPermissionSet>;

const ALL_PERMISSIONS: CircleAdminPermissionSet = {
  membership_approval: true,
  role_assignment: true,
  content_moderation: true,
};

const DEFAULT_PERMISSIONS: Record<"admin" | "moderator", CircleAdminPermissionSet> = {
  admin: {
    membership_approval: true,
    role_assignment: false,
    content_moderation: true,
  },
  moderator: {
    membership_approval: false,
    role_assignment: false,
    content_moderation: true,
  },
};

/**
 * Owner and Co-Owner retain the complete administrative capability set.
 * Fine-grained permission toggles apply to Admin and Moderator assignments.
 */
export function resolveCircleAdminPermissions(
  role: CircleAdminRole,
  overrides: CircleAdminPermissionOverrides = {},
): CircleAdminPermissionSet {
  if (role === "owner" || role === "co_owner") return { ...ALL_PERMISSIONS };
  return { ...DEFAULT_PERMISSIONS[role], ...overrides };
}

export type CircleAdminRoleAction = "assign" | "revoke";

/**
 * Role-management boundaries:
 * - Owner may manage Co-Owners, Admins and Moderators, but never another Owner.
 * - Co-Owner may manage Admins and Moderators only.
 * - Admin and Moderator cannot grant or revoke administrative roles.
 * - An Admin invite requires the target to hold a qualifying engagement badge.
 */
export function canManageCircleAdminRole({
  actorRole,
  targetRole,
  action,
  targetHasQualifyingBadge = false,
}: {
  actorRole: CircleAdminRole;
  targetRole: CircleAdminRole;
  action: CircleAdminRoleAction;
  targetHasQualifyingBadge?: boolean;
}): boolean {
  if (targetRole === "owner") return false;
  if (actorRole === "owner") {
    return targetRole !== "owner" &&
      (targetRole !== "admin" || action !== "assign" || targetHasQualifyingBadge);
  }
  if (actorRole === "co_owner") {
    return (targetRole === "admin" || targetRole === "moderator") &&
      (targetRole !== "admin" || action !== "assign" || targetHasQualifyingBadge);
  }
  return false;
}

/** Check a capability using the role's effective, server-stored overrides. */
export function hasCircleAdminCapability(
  role: CircleAdminRole,
  capability: CircleAdminCapability,
  overrides: CircleAdminPermissionOverrides = {},
): boolean {
  return resolveCircleAdminPermissions(role, overrides)[capability];
}

/** Prevent a lower tier from managing a higher or equal tier. */
export function canManageCircleAdminMember(
  actorRole: CircleAdminRole,
  targetRole: CircleAdminRole,
): boolean {
  const rank: Record<CircleAdminRole, number> = {
    owner: 4,
    co_owner: 3,
    admin: 2,
    moderator: 1,
  };
  return actorRole === "owner"
    ? targetRole !== "owner"
    : actorRole === "co_owner"
      ? rank[targetRole] < rank.co_owner
      : false;
}
