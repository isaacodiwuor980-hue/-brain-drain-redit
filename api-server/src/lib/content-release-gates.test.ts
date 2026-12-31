import { describe, expect, it } from "vitest";
import { CONTENT_RELEASE_GATES } from "./content-release-gates";

describe("source-owned release interlocks", () => {
  it("opens only what the owner switched on: posts, moderation, weighted votes and matching", () => {
    expect(Object.isFrozen(CONTENT_RELEASE_GATES)).toBe(true);
    expect(CONTENT_RELEASE_GATES).toEqual({
      postModerationOperations: true,
      ownPostRemoval: false,
      tsrgCandidateSnapshots: false,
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
      profileFieldVisibility: false,
      following: false,
      legacyTopicDiscovery: false,
      weightedVotes: true,
      brainSnapshotCas: false,
      brainCollaboration: false,
      mentorship: false,
      feedInterestTracking: false,
      mutualMatch: true,
      xpLedger: false,
    });
  });
});
