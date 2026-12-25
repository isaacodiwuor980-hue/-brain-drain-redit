import { describe, expect, it } from "vitest";
import { CONTENT_RELEASE_GATES } from "./content-release-gates";

describe("source-owned release interlocks", () => {
  it("keeps every shared-content and privileged-operation approval closed", () => {
    expect(Object.isFrozen(CONTENT_RELEASE_GATES)).toBe(true);
    expect(CONTENT_RELEASE_GATES).toEqual({
      postModerationOperations: false,
      tsrgCandidateSnapshots: false,
      sharedPosts: false,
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
      profileFieldVisibility: false,
      following: false,
      legacyTopicDiscovery: false,
      weightedVotes: false,
      brainSnapshotCas: false,
      brainCollaboration: false,
      mentorship: false,
      feedInterestTracking: false,
      mutualMatch: false,
      xpLedger: false,
      mutualMatch: false,
    });
  });
});
