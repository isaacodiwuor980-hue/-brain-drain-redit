/**
 * Non-overridable release interlocks for shared-content surfaces.
 *
 * These source-owned approvals intentionally remain false until the full
 * visibility, block, moderation, ownership, and two-account acceptance gates
 * for each surface have passed. Environment variables and database flags
 * cannot override these approvals.
 */
export const CONTENT_RELEASE_GATES = Object.freeze({
  // Switched on by the owner on 2026-12-31 so published posts can be hidden.
  postModerationOperations: true,
  // Authors removing their own post: remove_own_post_v1 is not in the database yet.
  ownPostRemoval: false,
  tsrgCandidateSnapshots: false,
  // Posts and voting switched on by the owner on 2026-12-29.
  sharedPosts: true,
  savedPosts: false,
  userBlocks: false,
  accountLifecycle: false,
  sharedHabits: false,
  sharedMessaging: false,
  sharedComments: false,
  sharedStories: false,
  sharedCircles: false,
  circleNotifications: false,
  liveRooms: false,
  phoneVerification: false,
  xpLedger: false,
  profileFieldVisibility: false,
  following: false,
  legacyTopicDiscovery: false,
  weightedVotes: true,
  brainSnapshotCas: false,
  brainCollaboration: false,
  mentorship: false,
  feedInterestTracking: false,
  // Switched on by the owner on 2026-12-28 after its database changes were applied.
  mutualMatch: true,
});
