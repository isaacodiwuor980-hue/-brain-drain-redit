/**
 * Non-overridable release interlocks for shared-content surfaces.
 *
 * These source-owned approvals intentionally remain false until the full
 * visibility, block, moderation, ownership, and two-account acceptance gates
 * for each surface have passed. Environment variables and database flags
 * cannot override these approvals.
 */
export const CONTENT_RELEASE_GATES = Object.freeze({
  postModerationOperations: false,
  tsrgCandidateSnapshots: false,
  sharedPosts: false,
  sharedHabits: false,
  sharedMessaging: false,
  sharedComments: false,
  sharedStories: false,
  sharedCircles: false,
  sharedCircleInvitations: false,
  sharedCircleEvents: false,
  following: false,
  legacyTopicDiscovery: false,
  weightedVotes: false,
  brainSnapshotCas: false,
  brainCollaboration: false,
  mentorship: false,
  feedInterestTracking: false,
});
