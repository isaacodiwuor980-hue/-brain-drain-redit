/**
 * Room migration — pure derivation helpers.
 *
 * Kept in their own module so the core Room semantics (role + visibility
 * mapping) are unit-testable without rendering React. The Community page
 * imports these; the logic itself has no UI or storage dependencies.
 */

export type RoomRole = "steward" | "curator" | "contributor" | "observer";
export type RoomVisibility = "open" | "gated" | "sealed";

const VALID_ROOM_ROLES = new Set<RoomRole>(["steward", "curator", "contributor", "observer"]);

/**
 * Derive the viewer's Room role for display and gating.
 * - A valid stored `role` always wins.
 * - Otherwise a member defaults to "contributor".
 * - Non-members (not_member / pending) return null — no badge, read-only.
 *
 * Note: in the local-first model the `role` lives on the current user's
 * Community record, so this reflects the viewer's own role on this device.
 * Cross-user role assignment requires the cloud-sync phase.
 */
export function getRoomRole(community: { role?: string; joinStatus?: string }): RoomRole | null {
  if (community.role && VALID_ROOM_ROLES.has(community.role as RoomRole)) {
    return community.role as RoomRole;
  }
  if (community.joinStatus === "member") return "contributor";
  return null;
}

/**
 * Derive Room visibility from the canonical `privacy` field:
 *   public     → open
 *   restricted → gated
 *   private    → sealed (label only — no crypto in Phases 1–7)
 *
 * `privacy` is the single source of truth (blueprint §4.1). `visibility` is a
 * *projection*, never a second decision: a stored `visibility` is only read when
 * no `privacy` value exists at all, so a stale stored label can never contradict
 * the setting a steward actually chose. Defaults to "open" when neither is set.
 */
export function getRoomVisibility(
  community: { visibility?: string; privacy?: string },
): RoomVisibility {
  if (community.privacy === "restricted") return "gated";
  if (community.privacy === "private") return "sealed";
  if (community.privacy === "public") return "open";
  if (community.visibility === "gated" || community.visibility === "sealed" || community.visibility === "open") {
    return community.visibility;
  }
  return "open";
}
