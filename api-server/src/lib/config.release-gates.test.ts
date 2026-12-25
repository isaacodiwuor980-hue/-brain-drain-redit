import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("runtime release defaults", () => {
  it("keeps new shared feed and moderation switches disabled without explicit environment approval", async () => {
    for (const name of [
      "SUPABASE_POST_MODERATION_ENABLED",
      "SUPABASE_TSRG_SNAPSHOT_CANDIDATES_ENABLED",
      "SUPABASE_TSRG_LIVE_ENABLED",
      "SUPABASE_SHARED_POSTS_ENABLED",
      "SUPABASE_SAVED_POSTS_ENABLED",
      "SUPABASE_USER_BLOCKS_ENABLED",
      "SUPABASE_ACCOUNT_LIFECYCLE_ENABLED",
      "SUPABASE_SHARED_STORIES_ENABLED",
      "SUPABASE_SHARED_COMMUNITIES_ENABLED",
      "SUPABASE_SHARED_CIRCLE_INVITATIONS_ENABLED",
      "SUPABASE_SHARED_CIRCLE_EVENTS_ENABLED",
      "SUPABASE_SHARED_CIRCLE_MODERATION_QUEUE_ENABLED",
      "SUPABASE_SHARED_CIRCLE_CONTENT_ENABLED",
      "SUPABASE_SHARED_CIRCLE_PLATFORM_ENABLED",
      "SUPABASE_CIRCLE_NOTIFICATIONS_ENABLED",
      "SUPABASE_LIVE_ROOMS_ENABLED",
      "SUPABASE_PHONE_VERIFICATION_ENABLED",
      "SUPABASE_BRAIN_COLLABORATION_ENABLED",
      "SUPABASE_SHARED_COMMENTS_ENABLED",
      "SUPABASE_WEIGHTED_AGREEMENT_ENABLED",
      "SUPABASE_FOLLOWING_ENABLED",
      "SUPABASE_SHARED_MESSAGING_ENABLED",
      "SUPABASE_SHARED_HABITS_ENABLED",
      "SUPABASE_BRAIN_SNAPSHOT_CAS_ENABLED",
      "SUPABASE_MENTORSHIP_ENABLED",
      "SUPABASE_MUTUAL_MATCH_ENABLED",
    ]) {
      vi.stubEnv(name, "");
    }

    vi.stubEnv("TSRG_CURSOR_SECRET", "");
    vi.stubEnv("CIRCLE_INVITATION_TOKEN_SECRET", "");
    vi.resetModules();

    const { config } = await import("./config");
    expect(config.features.postModerationEnabled).toBe(false);
    expect(config.features.tsrgSnapshotCandidatesEnabled).toBe(false);
    expect(config.features.tsrgLiveEnabled).toBe(false);
    expect(config.features.sharedPostsEnabled).toBe(false);
    expect(config.features.savedPostsEnabled).toBe(false);
    expect(config.features.userBlocksEnabled).toBe(false);
    expect(config.features.accountLifecycleEnabled).toBe(false);
    expect(config.features.sharedStoriesEnabled).toBe(false);
    expect(config.features.sharedCommunitiesEnabled).toBe(false);
    expect(config.features.sharedCircleInvitationsEnabled).toBe(false);
    expect(config.features.sharedCircleEventsEnabled).toBe(false);
    expect(config.features.sharedCircleModerationQueueEnabled).toBe(false);
    expect(config.features.sharedCircleContentEnabled).toBe(false);
    expect(config.features.sharedCirclePlatformEnabled).toBe(false);
    expect(config.features.circleNotificationsEnabled).toBe(false);
    expect(config.features.liveRoomsEnabled).toBe(false);
    expect(config.features.phoneVerificationEnabled).toBe(false);
    expect(config.features.brainCollaborationEnabled).toBe(false);
    expect(config.features.sharedCommentsEnabled).toBe(false);
    expect(config.features.weightedAgreementEnabled).toBe(false);
    expect(config.features.mentorshipEnabled).toBe(false);
    expect(config.features.sharedMessagingEnabled).toBe(false);
    expect(config.features.sharedHabitsEnabled).toBe(false);
    expect(config.features.followingEnabled).toBe(false);
    expect(config.features.brainSnapshotCasEnabled).toBe(false);
    expect(config.features.mutualMatchEnabled).toBe(false);
    expect(config.tsrg.cursorSecret).toBe("");
    expect(config.circleInvitations.tokenSecret).toBe("");
  });
});
