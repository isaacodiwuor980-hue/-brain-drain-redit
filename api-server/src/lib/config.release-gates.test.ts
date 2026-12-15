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
      "SUPABASE_SHARED_STORIES_ENABLED",
      "SUPABASE_SHARED_COMMUNITIES_ENABLED",
      "SUPABASE_BRAIN_COLLABORATION_ENABLED",
      "SUPABASE_SHARED_COMMENTS_ENABLED",
      "SUPABASE_WEIGHTED_VOTING_ENABLED",
      "SUPABASE_MENTORSHIP_ENABLED",
    ]) {
      vi.stubEnv(name, "");
    }

    vi.stubEnv("TSRG_CURSOR_SECRET", "");
    vi.resetModules();

    const { config } = await import("./config");
    expect(config.features.postModerationEnabled).toBe(false);
    expect(config.features.tsrgSnapshotCandidatesEnabled).toBe(false);
    expect(config.features.tsrgLiveEnabled).toBe(false);
    expect(config.features.sharedPostsEnabled).toBe(false);
    expect(config.features.sharedStoriesEnabled).toBe(false);
    expect(config.features.sharedCommunitiesEnabled).toBe(false);
    expect(config.features.brainCollaborationEnabled).toBe(false);
    expect(config.features.sharedCommentsEnabled).toBe(false);
    expect(config.features.weightedVotingEnabled).toBe(false);
    expect(config.features.mentorshipEnabled).toBe(false);
    expect(config.tsrg.cursorSecret).toBe("");
  });
});
