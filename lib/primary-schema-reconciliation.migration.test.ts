import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const PRIMARY_MISSING_MIGRATIONS = [
  "supabase/migrations/0039_idempotent_public_post_creation.sql",
  "supabase/migrations/0040_serialize_post_creation_retries.sql",
  "supabase/migrations/0041_versioned_onboarding_state.sql",
  "supabase/migrations/0042_strict_onboarding_json_validation.sql",
  "supabase/migrations/0043_commit_onboarding_profile_fields.sql",
  "supabase/migrations/0047_expert_application_uniqueness.sql",
  "supabase/migrations/0051_auth_profile_username_collision_fallback.sql",
  "supabase/migrations/0054_atomic_idempotent_conversation_messages.sql",
  "supabase/migrations/0057_message_history_keyset_index.sql",
  "supabase/migrations/0058_atomic_mentorship_lifecycle.sql",
  "supabase/migrations/0059_idempotent_onboarding_operations.sql",
  "supabase/migrations/0060_atomic_conversation_history_authorization.sql",
  "supabase/migrations/0061_revoke_legacy_brain_snapshot_writer.sql",
  "supabase/migrations/0062_atomic_conversation_list_and_dm_creation.sql",
  "supabase/migrations/0063_reassert_weighted_vote_legacy_revocations.sql",
  "supabase/migrations/0064_revoke_direct_onboarding_writes.sql",
  "supabase/migrations/0066_seed_general_legacy_topic_classification.sql",
  "supabase/migrations/20261213133000_weighted_post_and_binary_comment_votes_v1.sql",
  "supabase/migrations/20261213170000_private_by_default_tsrg_snapshots_v1.sql",
  "supabase/migrations/20261213190100_tsrg_snapshot_retention_v1.sql",
  "supabase/migrations/20261214110000_retire_legacy_identity_bridge.sql",
  "supabase/migrations/20261214113300_post_moderation_decisions_v1.sql",
  "supabase/migrations/20261214124000_tsrg_snapshot_request_lookup_v1.sql",
  "supabase/migrations/20261215120000_post_only_authorized_weighted_votes_v1.sql",
  "supabase/migrations/20261216150000_tsrg_default_coordination_state.sql",
  "supabase/migrations/20261217090000_user_follows_count_sync_v1.sql",
  "supabase/migrations/20261218120000_mutual_match_profile_fields_v1.sql",
  "supabase/migrations/20261218130000_mutual_match_signals_v1.sql",
  "supabase/migrations/20261218140000_mutual_match_handshakes_v1.sql",
  "supabase/migrations/20261218150000_mutual_match_explicit_opt_in_v1.sql",
  "supabase/migrations/20261221140000_circle_settings_rpc_v1.sql",
  "supabase/migrations/20261221150000_circle_admin_governance_v1.sql",
  "supabase/migrations/20261222120000_story_media_path_regex_hardening_v1.sql",
  "supabase/migrations/20261222180000_circle_member_lifecycle_v1.sql",
  "supabase/migrations/20261222190000_circle_moderation_read_v1.sql",
  "supabase/proposals/central_content_authorization_v1.sql",
  "supabase/proposals/0032_brain_collaboration_fk_indexes_v1.sql",
  "supabase/proposals/0049_post_20261222_fk_indexes_v1.sql",
  "supabase/proposals/0050_community_members_insert_policy_hardening_v1.sql",
  "supabase/proposals/0051_primary_post_reconciliation_fk_indexes_v1.sql",
] as const;

async function buildLivePrimaryFixture() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;

    CREATE SCHEMA auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      email text UNIQUE,
      raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz,
      banned_until timestamptz,
      is_anonymous boolean NOT NULL DEFAULT false
    );
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULL::uuid $fn$;

    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (
      id text PRIMARY KEY,
      name text NOT NULL,
      public boolean NOT NULL DEFAULT false,
      file_size_limit bigint,
      allowed_mime_types text[]
    );
    CREATE TABLE storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id text NOT NULL,
      name text NOT NULL
    );
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    INSERT INTO storage.buckets(id, name, public) VALUES
      ('profile-media', 'profile-media', true),
      ('stories-media', 'stories-media', false);

    CREATE SCHEMA private;
    GRANT USAGE ON SCHEMA private TO authenticated;

    CREATE TABLE public.topics (
      id text PRIMARY KEY,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      category text NOT NULL DEFAULT 'General',
      "order" integer NOT NULL DEFAULT 0
    );
    INSERT INTO public.topics(id, name, description, category, "order")
    VALUES ('general', 'General', 'General', 'General', 0);

    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text UNIQUE NOT NULL,
      display_name text NOT NULL DEFAULT '',
      bio text NOT NULL DEFAULT '',
      avatar_url text,
      category text,
      pinned_details text,
      personal_details jsonb NOT NULL DEFAULT '{}'::jsonb,
      family jsonb NOT NULL DEFAULT '{}'::jsonb,
      tags jsonb NOT NULL DEFAULT '{}'::jsonb,
      follower_count integer NOT NULL DEFAULT 0,
      following_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      is_expert boolean NOT NULL DEFAULT false,
      expert_id uuid,
      is_discoverable boolean NOT NULL DEFAULT true,
      cover_url text
    );

    CREATE TABLE public.app_admins (
      user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      granted_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.brains (
      id text PRIMARY KEY,
      author_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      title text NOT NULL DEFAULT ''
    );
    CREATE TABLE public.missions (
      id text PRIMARY KEY,
      user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE
    );
    CREATE TABLE public.milestones (
      id text PRIMARY KEY,
      mission_id text REFERENCES public.missions(id) ON DELETE CASCADE
    );

    -- Live Primary divergent core tables (D1..D11)
    CREATE TABLE public.posts (
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      topic_id text NOT NULL REFERENCES public.topics(id),
      content text NOT NULL,
      post_type text NOT NULL DEFAULT 'post',
      event jsonb,
      media_urls text[] NOT NULL DEFAULT '{}'::text[],
      brain_id text REFERENCES public.brains(id) ON DELETE SET NULL,
      comment_count integer NOT NULL DEFAULT 0,
      repost_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      title text,
      tags text[] NOT NULL DEFAULT '{}'::text[]
    );

    CREATE TABLE public.comments (
      id text PRIMARY KEY,
      post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
      parent_id text REFERENCES public.comments(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      source_links integer NOT NULL DEFAULT 0,
      is_deleted boolean NOT NULL DEFAULT false
    );

    CREATE TABLE public.reactions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_type text NOT NULL CHECK (target_type IN ('post', 'comment', 'check_in', 'brain')),
      target_id text NOT NULL,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      reaction_type text NOT NULL CHECK (reaction_type IN ('upvote', 'downvote', 'repost')),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (target_type, target_id, user_id, reaction_type)
    );

    CREATE TABLE public.communities (
      id text PRIMARY KEY,
      name text NOT NULL,
      description text NOT NULL DEFAULT '',
      image text,
      icon text,
      member_count integer NOT NULL DEFAULT 0,
      weekly_goal text,
      created_at timestamptz NOT NULL DEFAULT now(),
      created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      is_private boolean NOT NULL DEFAULT false,
      tags text[] NOT NULL DEFAULT '{}'::text[]
    );

    CREATE TABLE public.community_members (
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'member',
      joined_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (community_id, user_id),
      CONSTRAINT community_members_role_check CHECK (role = ANY (ARRAY['owner'::text, 'admin'::text, 'moderator'::text, 'member'::text]))
    );

    CREATE TABLE public.habits (
      id text PRIMARY KEY,
      new_routine text NOT NULL,
      anchor_habit text NOT NULL,
      timing text NOT NULL CHECK (timing IN ('before', 'after')),
      reward text NOT NULL,
      topic text NOT NULL,
      milestone_id text REFERENCES public.milestones(id) ON DELETE SET NULL,
      mission_id text REFERENCES public.missions(id) ON DELETE SET NULL,
      completion_log jsonb NOT NULL DEFAULT '[]'::jsonb,
      target_streak integer NOT NULL DEFAULT 7,
      author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      author_name text NOT NULL DEFAULT 'Anonymous',
      status text NOT NULL DEFAULT 'private' CHECK (status IN ('private', 'in_review', 'published')),
      reviewer_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      published_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.user_follows (
      follower_id text NOT NULL,
      followee_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (follower_id, followee_id)
    );

    CREATE TABLE public.reports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      target_type text NOT NULL,
      target_id text NOT NULL,
      reason text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'open',
      reviewer_id uuid,
      reviewed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.experts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      display_name text NOT NULL DEFAULT '',
      credential_status text NOT NULL DEFAULT 'draft',
      is_public boolean NOT NULL DEFAULT false
    );

    CREATE TABLE public.mentors (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      expert_id uuid NOT NULL REFERENCES public.experts(id) ON DELETE CASCADE,
      mentor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      mentee_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      topic_id text,
      status text NOT NULL DEFAULT 'requested',
      goal text,
      started_at timestamptz,
      ends_at timestamptz,
      completed_at timestamptz,
      completion_notes text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.conversations (
      id text PRIMARY KEY,
      last_message text,
      last_message_at timestamptz,
      unread_count integer NOT NULL DEFAULT 0,
      is_brain boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.conversation_participants (
      conversation_id text NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'member',
      joined_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (conversation_id, user_id)
    );

    CREATE TABLE public.messages (
      id text PRIMARY KEY,
      conversation_id text NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
      sender_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.onboarding (
      user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      current_step text NOT NULL DEFAULT 'profile',
      profile_completed_at timestamptz,
      interests_completed_at timestamptz,
      personality_completed_at timestamptz,
      experts_completed_at timestamptz,
      completed_at timestamptz,
      scratch jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.stories (
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      author_name text NOT NULL,
      author_avatar text,
      story_type text NOT NULL DEFAULT 'text',
      content text NOT NULL DEFAULT '',
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      brain_id text,
      visibility text NOT NULL DEFAULT 'private',
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours'
    );

    CREATE TABLE public.story_media_upload_registry (
      upload_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      object_path text NOT NULL
    );

    CREATE TABLE public.story_media_cleanup_jobs (
      story_id text NOT NULL,
      owner_id uuid NOT NULL,
      object_path text NOT NULL,
      PRIMARY KEY (story_id, object_path)
    );

    CREATE TABLE public.user_identity_map (
      firebase_subject text NOT NULL,
      supabase_uid uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (firebase_subject)
    );

    CREATE TABLE public.server_feature_flags (
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO public.server_feature_flags(name, enabled) VALUES
      ('binary_comment_votes_v1', false),
      ('block_enforcement_v1', false),
      ('brain_collaboration_v1', false),
      ('brain_snapshot_cas_v1', false),
      ('experimental_tsrg_feed', false),
      ('feed_interest_tracking_v2', false),
      ('following_feed_v1', false),
      ('mentorship_v1', false),
      ('moderation_v1', false),
      ('post_visibility_v1', false),
      ('shared_comments_v1', false),
      ('shared_communities_v1', false),
      ('shared_habits_v1', false),
      ('shared_messaging_v1', false),
      ('shared_posts_v1', false),
      ('shared_stories_v1', false),
      ('tsrg_live_v1', false),
      ('tsrg_snapshot_v1', false),
      ('weighted_votes_v2', false);

    CREATE TABLE public.reputation (
      user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      xp integer NOT NULL DEFAULT 0,
      level integer NOT NULL DEFAULT 1,
      streak integer NOT NULL DEFAULT 0,
      last_active_date date,
      total_missions_completed integer NOT NULL DEFAULT 0,
      total_brains_created integer NOT NULL DEFAULT 0,
      total_check_ins integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.xp_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      type text NOT NULL,
      xp_gained integer NOT NULL DEFAULT 0,
      description text NOT NULL DEFAULT ''
    );
    CREATE TABLE public.notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      type text NOT NULL DEFAULT 'info'
    );

    -- Live Primary functions, duplicate triggers, and 7 private.* RLS policies
    CREATE FUNCTION private.is_community_admin(p_community_id text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (
        SELECT 1 FROM public.community_members
        WHERE community_id = p_community_id
          AND user_id = (SELECT auth.uid())
          AND role IN ('owner', 'admin', 'moderator')
      );
    $$;
    CREATE FUNCTION private.is_moderator() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (SELECT 1 FROM public.app_admins WHERE user_id = (SELECT auth.uid()));
    $$;
    GRANT EXECUTE ON FUNCTION private.is_community_admin(text) TO authenticated;
    GRANT EXECUTE ON FUNCTION private.is_moderator() TO authenticated;

    CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = 'auth', 'public' AS $$
    BEGIN
      INSERT INTO public.profiles(id, username, display_name)
      VALUES (new.id, lower(split_part(coalesce(new.raw_user_meta_data->>'email', ''), '@', 1)), 'New Builder')
      ON CONFLICT (id) DO NOTHING;
      RETURN NULL;
    END;
    $$;
    CREATE TRIGGER handle_new_user AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
    CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

    CREATE FUNCTION public.handle_new_community() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
      IF new.created_by IS NOT NULL THEN
        INSERT INTO public.community_members(community_id, user_id, role)
        VALUES (new.id, new.created_by, 'owner')
        ON CONFLICT (community_id, user_id) DO UPDATE SET role = 'owner';
      END IF;
      RETURN new;
    END;
    $$;
    CREATE TRIGGER on_community_created AFTER INSERT ON public.communities FOR EACH ROW EXECUTE FUNCTION public.handle_new_community();

    CREATE FUNCTION public.sync_community_member_count() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    DECLARE target text;
    BEGIN
      target := CASE WHEN tg_op = 'DELETE' THEN OLD.community_id ELSE NEW.community_id END;
      UPDATE public.communities c
         SET member_count = (SELECT count(*) FROM public.community_members m WHERE m.community_id = target)
       WHERE c.id = target;
      RETURN NULL;
    END;
    $$;
    CREATE TRIGGER community_member_count_sync AFTER INSERT OR DELETE ON public.community_members FOR EACH ROW EXECUTE FUNCTION public.sync_community_member_count();

    CREATE FUNCTION public.update_post_comment_count() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    DECLARE affected_post_id text;
    BEGIN
      affected_post_id := CASE WHEN tg_op = 'DELETE' THEN OLD.post_id ELSE NEW.post_id END;
      UPDATE public.posts
         SET comment_count = (SELECT count(*) FROM public.comments c WHERE c.post_id = affected_post_id)
       WHERE id = affected_post_id;
      RETURN NULL;
    END;
    $$;
    CREATE TRIGGER comments_count_sync AFTER INSERT OR DELETE ON public.comments FOR EACH ROW EXECUTE FUNCTION public.update_post_comment_count();

    -- Enable RLS & add exact Primary policies (table grants already revoked)
    DO $policies$
    DECLARE tbl text;
    BEGIN
      FOREACH tbl IN ARRAY ARRAY[
        'posts','comments','reactions','communities','community_members',
        'habits','user_follows','reports','profiles','onboarding','mentors',
        'experts','conversations','conversation_participants','messages',
        'stories','story_media_upload_registry','story_media_cleanup_jobs',
        'brains','missions','milestones','topics','reputation','xp_events',
        'notifications','user_identity_map','server_feature_flags','app_admins'
      ] LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
        EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);
      END LOOP;
    END
    $policies$;

    CREATE POLICY "authenticated users can create communities" ON public.communities FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = created_by);
    CREATE POLICY "community admins can update their community" ON public.communities FOR UPDATE TO authenticated USING (private.is_community_admin(id)) WITH CHECK (private.is_community_admin(id));
    CREATE POLICY "community owners can delete their community" ON public.communities FOR DELETE TO authenticated USING (private.is_community_admin(id));
    CREATE POLICY "community admins can manage members" ON public.community_members FOR UPDATE TO authenticated USING (private.is_community_admin(community_id) OR (SELECT auth.uid()) = user_id);
    CREATE POLICY rls_v2_community_members_delete_admin_or_self ON public.community_members FOR DELETE TO authenticated USING (private.is_community_admin(community_id) OR (SELECT auth.uid()) = user_id);
    CREATE POLICY "users can join public communities" ON public.community_members FOR INSERT TO authenticated WITH CHECK ((((SELECT auth.uid()) = user_id) AND EXISTS (SELECT 1 FROM public.communities c WHERE c.id = community_members.community_id AND c.is_private = false)) OR private.is_community_admin(community_id));
    CREATE POLICY "moderators can triage reports" ON public.reports FOR UPDATE TO authenticated USING (private.is_moderator()) WITH CHECK (private.is_moderator());
    CREATE POLICY "users can file reports" ON public.reports FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = reporter_id);
    CREATE POLICY "users can see their own reports" ON public.reports FOR SELECT TO authenticated USING (((SELECT auth.uid()) = reporter_id) OR private.is_moderator());
    CREATE POLICY "user_follows follower delete" ON public.user_follows FOR DELETE TO authenticated USING (follower_id = ((SELECT auth.uid()))::text);
    CREATE POLICY "user_follows follower insert" ON public.user_follows FOR INSERT TO authenticated WITH CHECK (follower_id = ((SELECT auth.uid()))::text);
    CREATE POLICY "user_follows participant read" ON public.user_follows FOR SELECT TO authenticated USING (follower_id = ((SELECT auth.uid()))::text OR followee_id = ((SELECT auth.uid()))::text);
  `);

  const userA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";
  await db.query(
    "INSERT INTO auth.users(id, email, raw_user_meta_data) VALUES ($1, 'a@example.test', $2::jsonb), ($3, 'b@example.test', $4::jsonb)",
    [
      userA,
      JSON.stringify({ email: "a@example.test", username: "alice", full_name: "Alice" }),
      userB,
      JSON.stringify({ email: "b@example.test", username: "bob", full_name: "Bob" }),
    ],
  );
  for (let i = 1; i <= 16; i++) {
    await db.query(
      "INSERT INTO public.posts(id, user_id, topic_id, content) VALUES ($1, $2, 'general', $3)",
      [`legacy-post-${i}`, userA, `Legacy post ${i}`],
    );
  }
  await db.query(
    "INSERT INTO public.comments(id, post_id, user_id, content, is_deleted, updated_at) VALUES ('legacy-comment-1', 'legacy-post-1', $1, 'Deleted legacy', true, '2026-11-10T00:00:00Z')",
    [userB],
  );
  for (let i = 1; i <= 6; i++) {
    await db.query(
      "INSERT INTO public.reactions(target_type, target_id, user_id, reaction_type) VALUES ('post', $1, $2, 'upvote')",
      [`legacy-post-${i}`, userB],
    );
  }
  await db.query(
    "INSERT INTO public.communities(id, name, description, created_by, is_private) VALUES ('legacy-circle-1', 'Legacy Circle', 'Private legacy circle', $1, true), ('demo-circle', 'Nairobi Builders', 'Public demo circle', $1, false)",
    [userA],
  );
  await db.query(
    "INSERT INTO public.conversations(id) VALUES ('51363f28-ad1a-4e82-b483-5434f7b9eb31')",
  );
  await db.query(
    "INSERT INTO public.habits(id, new_routine, anchor_habit, timing, reward, topic, completion_log, author_id) VALUES ('legacy-habit-1', 'Stretch', 'Wake up', 'after', 'Water', 'health', '[\"2026-12-01\",\"2026-12-02\"]'::jsonb, $1)",
    [userA],
  );

  return { db, userA, userB };
}

describe("primary schema reconciliation proposal 0035 + full upgrade sequence (W3)", () => {
  it("fails closed when legacy text user_follows is non-empty or habits has NULL author_id", async () => {
    const { db: dbFollows } = await buildLivePrimaryFixture();
    await dbFollows.query(
      "INSERT INTO public.user_follows(follower_id, followee_id) VALUES ('fb-a', 'fb-b')",
    );
    const sql0035 = await readFile(
      "supabase/proposals/0035_primary_schema_reconciliation_d1_d11_v1.sql",
      "utf8",
    );
    await expect(dbFollows.exec(sql0035)).rejects.toThrow(
      /manual identity reconciliation required/i,
    );
    await dbFollows.close();

    const { db: dbHabits } = await buildLivePrimaryFixture();
    await dbHabits.query(
      "INSERT INTO public.habits(id, new_routine, anchor_habit, timing, reward, topic, author_id) VALUES ('orphan-h', 'Read', 'Coffee', 'after', 'Smile', 'general', NULL)",
    );
    await expect(dbHabits.exec(sql0035)).rejects.toThrow(/NULL author_id/i);
    await dbHabits.close();
  }, 30_000);

  it("reconciles Primary D1..D11, runs all 40 missing canonical migrations + proposals (incl. Mutual Match & 0049/0050/0051), preserves legacy rows, and is idempotent", async () => {
    const { db, userA, userB } = await buildLivePrimaryFixture();
    try {
      const sql0035 = await readFile(
        "supabase/proposals/0035_primary_schema_reconciliation_d1_d11_v1.sql",
        "utf8",
      );
      await db.exec(sql0035);

      for (const file of PRIMARY_MISSING_MIGRATIONS) {
        const sql = await readFile(file, "utf8");
        try {
          await db.exec(sql);
        } catch (err) {
          throw new Error(`Upgrade step failed at ${file}`, { cause: err });
        }
      }

      // Idempotent second execution of 0035 after full upgrade
      await db.exec(sql0035);

      // Legacy data integrity checks
      const postStates = await db.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.posts p JOIN public.post_moderation_state m ON m.post_id = p.id WHERE p.visibility = 'private' AND m.status = 'pending'",
      );
      expect(postStates.rows[0].cnt).toBe(16);

      const legacyComment = await db.query(
        "SELECT is_deleted, deleted_at IS NOT NULL AS has_deleted_at FROM public.comments WHERE id = 'legacy-comment-1'",
      );
      expect(legacyComment.rows).toEqual([{ is_deleted: true, has_deleted_at: true }]);

      const legacyReactions = await db.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.reactions WHERE tier = 'mouth' AND reaction_tier_source = 'legacy_default'",
      );
      expect(legacyReactions.rows[0].cnt).toBe(6);

      const circleState = await db.query(
        "SELECT c.id, c.privacy, c.is_active, c.member_count, m.role, m.membership_status FROM public.communities c JOIN public.community_members m ON m.community_id = c.id ORDER BY c.id",
      );
      expect(circleState.rows).toEqual([
        {
          id: "demo-circle",
          privacy: "public",
          is_active: true,
          member_count: 1,
          role: "steward",
          membership_status: "active",
        },
        {
          id: "legacy-circle-1",
          privacy: "restricted",
          is_active: true,
          member_count: 1,
          role: "steward",
          membership_status: "active",
        },
      ]);

      // Functional RPC verification after reconciliation (incl. Mutual Match)
      await db.query(
        "SELECT public.create_community_v1('circle-new', $1::uuid, 'Circle New', 'Scope', NULL, NULL, NULL, 'restricted', 'Science', ARRAY['ai'], 'en', NULL, false)",
        [userA],
      );
      const joinStatus = await db.query<{ status: string }>(
        "SELECT public.join_community_v1('circle-new', $1::uuid) AS status",
        [userB],
      );
      expect(joinStatus.rows[0].status).toBe("pending");
      const circleCount = await db.query<{ member_count: number }>(
        "SELECT member_count FROM public.communities WHERE id = 'circle-new'",
      );
      expect(circleCount.rows[0].member_count).toBe(1);

      await db.query("SELECT public.set_user_follow_v1($1::uuid, $2::uuid, true)", [userA, userB]);
      const followCounts = await db.query(
        "SELECT (SELECT following_count FROM public.profiles WHERE id = $1) AS a_following, (SELECT follower_count FROM public.profiles WHERE id = $2) AS b_followers",
        [userA, userB],
      );
      expect(followCounts.rows[0]).toEqual({ a_following: 1, b_followers: 1 });

      await db.query(
        "SELECT public.save_private_habit_v1('habit-1', $1::uuid, 'Walk', 'Lunch', 'after', 'Tea', 'health', NULL, NULL, ARRAY['2026-12-22'], 7, 'Alice')",
        [userA],
      );
      const habitCount = await db.query<{ completion_log: string[] }>(
        "SELECT completion_log FROM public.habits WHERE id = 'habit-1'",
      );
      expect(habitCount.rows[0].completion_log).toEqual(["2026-12-22"]);
      const legacyHabit = await db.query<{ completion_log: string[] }>(
        "SELECT completion_log FROM public.habits WHERE id = 'legacy-habit-1'",
      );
      expect(legacyHabit.rows[0].completion_log).toEqual(["2026-12-01", "2026-12-02"]);

      // Mutual Match dark-gated defaults + explicit opt-in/handshake lifecycle
      const optInDefaults = await db.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.profiles WHERE mutual_match_opt_in = false",
      );
      expect(optInDefaults.rows[0].cnt).toBe(2);
      await db.query("SELECT public.set_mutual_match_opt_in_v1($1::uuid, true)", [userA]);
      await db.query("SELECT public.set_mutual_match_opt_in_v1($1::uuid, true)", [userB]);
      const mmCandidates = await db.query<{ id: string }>(
        "SELECT public.mutual_match_candidates_v1($1::uuid, ARRAY[]::text[], ARRAY[]::text[], 10) AS id",
        [userA],
      );
      expect(mmCandidates.rows.map((r) => r.id)).toEqual([userB]);
      const hs1 = await db.query<{ status: string }>("SELECT public.mutual_handshake_v1($1::uuid, $2::uuid) AS status", [
        userA,
        userB,
      ]);
      const hs2 = await db.query<{ status: string }>("SELECT public.mutual_handshake_v1($1::uuid, $2::uuid) AS status", [
        userB,
        userA,
      ]);
      expect(hs1.rows[0].status).toBe("initiated");
      expect(hs2.rows[0].status).toBe("confirmed");
      await db.query("SELECT public.set_mutual_match_opt_in_v1($1::uuid, false)", [userA]);
      await db.query("SELECT public.set_mutual_match_opt_in_v1($1::uuid, false)", [userB]);

      // Duplicate username collision safety via deduplicated on_auth_user_created trigger
      const userC = "33333333-3333-4333-8333-333333333333";
      const userD = "44444444-4444-4444-8444-444444444444";
      await db.query(
        "INSERT INTO auth.users(id, email, raw_user_meta_data) VALUES ($1, 'c@example.test', $2::jsonb), ($3, 'd@example.test', $4::jsonb)",
        [
          userC,
          JSON.stringify({ username: "alice", full_name: "Alice One" }),
          userD,
          JSON.stringify({ username: "alice", full_name: "Alice Two" }),
        ],
      );
      const userCProfile = await db.query<{ username: string }>("SELECT username FROM public.profiles WHERE id = $1", [
        userC,
      ]);
      const userDProfile = await db.query<{ username: string }>("SELECT username FROM public.profiles WHERE id = $1", [
        userD,
      ]);
      expect(userCProfile.rows[0].username).toBe("alice");
      expect(userDProfile.rows[0].username).toMatch(/^u_444444444444/);

      // Security postflight assertions (matching verifyIsolatedRestoreCatalog)
      const residualGrants = await db.query(
        `SELECT table_name, grantee, privilege_type
           FROM information_schema.role_table_grants
          WHERE table_schema = 'public'
            AND grantee IN ('PUBLIC', 'anon', 'authenticated')`,
      );
      expect(residualGrants.rows).toEqual([]);

      const residualColGrants = await db.query(
        `SELECT table_name, column_name, grantee, privilege_type
           FROM information_schema.column_privileges
          WHERE table_schema = 'public'
            AND grantee IN ('PUBLIC', 'anon', 'authenticated')`,
      );
      expect(residualColGrants.rows).toEqual([]);

      const residualFnGrants = await db.query(
        `SELECT n.nspname AS schema_name,
                p.proname AS function_name,
                pg_get_function_identity_arguments(p.oid) AS args
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname IN ('public', 'private', 'tsrg_private')
            AND p.prokind IN ('f', 'p')
            AND (
              has_function_privilege('public', p.oid, 'EXECUTE')
              OR has_function_privilege('anon', p.oid, 'EXECUTE')
              OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
            )
            AND NOT (
              n.nspname = 'private'
              AND p.proname IN (
                'can_self_join_public_community_v1',
                'is_current_user_conversation_participant'
              )
              AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
              AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
            )
          ORDER BY n.nspname, p.proname`,
      );
      expect(residualFnGrants.rows).toEqual([]);

      const noRlsTables = await db.query(
        `SELECT c.relname
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relkind IN ('r', 'p')
            AND c.relrowsecurity IS NOT TRUE
          ORDER BY c.relname`,
      );
      expect(noRlsTables.rows).toEqual([]);

      const privateAccess = await db.query(
        `SELECT
           has_schema_privilege('anon', 'private', 'USAGE') AS anon_private,
           has_schema_privilege('authenticated', 'private', 'USAGE') AS auth_private,
           has_schema_privilege('anon', 'tsrg_private', 'USAGE') AS anon_tsrg,
           has_schema_privilege('authenticated', 'tsrg_private', 'USAGE') AS auth_tsrg`,
      );
      expect(privateAccess.rows[0]).toEqual({
        anon_private: false,
        auth_private: false,
        anon_tsrg: false,
        auth_tsrg: false,
      });

      const enabledFlags = await db.query(
        "SELECT name FROM public.server_feature_flags WHERE enabled = true",
      );
      expect(enabledFlags.rows).toEqual([]);

      // 0049 + 0051 post-upgrade FK leading-column index coverage across upgraded tables
      const unindexedPostUpgradeFks = await db.query(
        `WITH target_fks(tbl, col) AS (
           VALUES
             ('comment_vote_operations', 'comment_id'),
             ('comment_vote_revisions', 'comment_id'),
             ('comment_votes', 'user_id'),
             ('community_admin_assignments', 'assigned_by'),
             ('community_admin_assignments', 'revoked_by'),
             ('community_admin_assignments', 'user_id'),
             ('community_admin_audit', 'actor_id'),
             ('community_admin_audit', 'target_user_id'),
             ('community_admin_qualifications', 'user_id'),
             ('community_admin_qualifications', 'verified_by'),
             ('community_member_bans', 'revoked_by'),
             ('mutual_handshakes', 'initiated_by'),
             ('mentorship_operations', 'mentorship_id'),
             ('tiered_post_votes', 'user_id'),
             ('topic_authority_grants', 'reviewer_id'),
             ('topic_authority_grants', 'topic_id')
         )
         SELECT t.tbl, t.col
         FROM target_fks t
         JOIN pg_class c ON c.relname = t.tbl
         JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = t.col AND a.attnum > 0 AND NOT a.attisdropped
         WHERE NOT EXISTS (
           SELECT 1 FROM pg_index idx
           WHERE idx.indrelid = c.oid
             AND idx.indisvalid
             AND idx.indisready
             AND (string_to_array(idx.indkey::text, ' ')::int2[])[1] = a.attnum
         )`,
      );
      expect(unindexedPostUpgradeFks.rows).toEqual([]);

      // 0050 hardened community_members INSERT policy + scoped private RLS helper
      const joinHelperPrivs = await db.query(
        `SELECT
           has_function_privilege('public', 'private.can_self_join_public_community_v1(text, uuid)', 'EXECUTE') AS pub_exec,
           has_function_privilege('anon', 'private.can_self_join_public_community_v1(text, uuid)', 'EXECUTE') AS anon_exec,
           has_function_privilege('authenticated', 'private.can_self_join_public_community_v1(text, uuid)', 'EXECUTE') AS auth_exec,
           has_function_privilege('service_role', 'private.can_self_join_public_community_v1(text, uuid)', 'EXECUTE') AS srv_exec`,
      );
      expect(joinHelperPrivs.rows[0]).toEqual({
        pub_exec: false,
        anon_exec: false,
        auth_exec: true,
        srv_exec: true,
      });

      const joinPolicy = await db.query<{ with_check: string }>(
        `SELECT with_check
           FROM pg_policies
          WHERE schemaname = 'public'
            AND tablename = 'community_members'
            AND policyname = 'users can join communities'`,
      );
      expect(joinPolicy.rows).toHaveLength(1);
      expect(joinPolicy.rows[0].with_check).toContain("can_self_join_public_community_v1");
    } finally {
      await db.close();
    }
  }, 60_000);
});
