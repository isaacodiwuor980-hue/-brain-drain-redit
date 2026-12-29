/**
 * Non-overridable source-owned release interlocks for extended Circle
 * platform capabilities (W1 / Circle Admin Platform Execution Plan Phases 2-6).
 *
 * Every interlock intentionally stays false until schema reconciliation,
 * isolated backup/restore verification, and real two-account signed-JWT
 * authorization checks pass for that specific Circle surface.
 * Environment variables and database feature flags cannot override these gates.
 */
export const CIRCLE_RELEASE_GATES = Object.freeze({
  invitations: false,
  events: false,
  moderationQueue: false,
  communityContent: false,
  chatSearchBadges: false,
  polls: false,
  subCircles: false,
});
