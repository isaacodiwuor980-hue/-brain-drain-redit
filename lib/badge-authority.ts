/**
 * Badge authority boundary (blueprint §4.4).
 *
 * Facebook renders Admin/Moderator toggles beside invented member badges and
 * then omits the badges from its "Standard roles" screen. Copying that layout
 * without separating authority from decoration would import the confusion:
 * a steward cannot tell which label grants power and which is a sticker.
 *
 * MindSpool therefore keeps the two concepts apart in code, not just in copy:
 *
 *  - Roles (`RoomRole` in `lib/room-logic.ts`) are the only authority: they
 *    decide tabs, role changes, approvals and stewardship transfer.
 *  - Badges are recognition only. Every badge policy carries the literal
 *    `authority: false` and `adminAssignable: false` types, so a badge object
 *    cannot be widened to `boolean`, passed where a role is expected, or used
 *    to gate anything without a type error.
 *
 * The compile-time anchors below fail `npm run typecheck` if either badge
 * model or this policy ever gains an authority-bearing type. `lib/badge-authority.test.ts`
 * pins the runtime values and the fact that role enforcement never reads a badge.
 */

import type { AchievementBadge } from "./extension-types";
import type { VerificationBadge } from "./types";

export interface BadgeAuthority {
  /** Always false: no badge grants a role, permission or admin capability. */
  readonly authority: false;
  /** Always false: Circle stewards cannot mint, grant or revoke badges. */
  readonly adminAssignable: false;
}

/** The single badge policy value. Frozen so no surface can mutate it at runtime. */
export const BADGE_AUTHORITY: BadgeAuthority = Object.freeze({
  authority: false,
  adminAssignable: false,
});

/** Chip text used wherever a badge control would otherwise be offered. */
export const BADGE_NOT_ASSIGNABLE_LABEL = "Not assignable";

/** The one line every Circle surface uses to state who awards badges. */
export const CIRCLE_BADGE_AUTHORITY_NOTE =
  "Badges come from MindSpool, not from Circle admins.";

/** Tab subtitle for the Circle admin Badges tab. */
export const CIRCLE_BADGE_TAB_DESCRIPTION =
  "Badges are awarded by MindSpool, not assigned by admins.";

// ── Compile-time anchors ─────────────────────────────────────────────────────
// A literal `false` widens to `boolean` if someone drops the `false` type, and
// `boolean extends false` is false — so the anchor becomes `never` and the
// assignment below is a type error. `npm run typecheck` is the enforcement.

type StaysFalse<T extends false> = T extends false ? true : never;

/** If `BadgeAuthority.authority` is ever widened, this line stops compiling. */
export const BADGE_AUTHORITY_IS_ALWAYS_FALSE: StaysFalse<BadgeAuthority["authority"]> = true;

/** Same rail for the non-assignability flag. */
export const BADGE_ADMIN_ASSIGNABLE_IS_ALWAYS_FALSE: StaysFalse<BadgeAuthority["adminAssignable"]> =
  true;

/** The badge models must carry the same literal, not an optional or boolean. */
export const VERIFICATION_BADGE_AUTHORITY_IS_ALWAYS_FALSE: StaysFalse<
  VerificationBadge["authority"]
> = true;
export const ACHIEVEMENT_BADGE_AUTHORITY_IS_ALWAYS_FALSE: StaysFalse<
  AchievementBadge["authority"]
> = true;
