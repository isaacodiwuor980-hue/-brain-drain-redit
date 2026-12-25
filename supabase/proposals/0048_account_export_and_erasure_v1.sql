-- PROPOSAL ONLY — do not apply.
--
-- W5 / PRIORITY_7 §1 / AUTHORIZATION_DATA_PATH_AUDIT §2.1:
-- Server-authoritative full account export (`export_own_account_v1`) and
-- transactional account erasure (`erase_own_account_v1`).
--
-- Security invariants:
--   * Strictly owner-scoped to `p_owner_id` (verified by the API from Auth JWT).
--   * Export NEVER discloses inbound blocks ("who blocked me") or auth secrets.
--   * Erasure is idempotent per `(user_id, request_id)`, collects Storage object
--     paths for bucket deletion, invokes `feed_erase_points_account` if present,
--     and leaves no direct browser table/function grants.

BEGIN;

CREATE TABLE IF NOT EXISTS public.account_erasure_receipts_v1 (
  user_id uuid NOT NULL,
  request_id uuid NOT NULL,
  storage_paths jsonb NOT NULL DEFAULT '[]'::jsonb,
  deleted_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  erased_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, request_id)
);

ALTER TABLE public.account_erasure_receipts_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_erasure_receipts_v1
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.export_own_account_v1(
  p_owner_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $export_fn$
DECLARE
  v_profile jsonb := 'null'::jsonb;
  v_brains jsonb := '[]'::jsonb;
  v_brain_nodes jsonb := '[]'::jsonb;
  v_posts jsonb := '[]'::jsonb;
  v_comments jsonb := '[]'::jsonb;
  v_habits jsonb := '[]'::jsonb;
  v_skills jsonb := '[]'::jsonb;
  v_personality jsonb := '[]'::jsonb;
  v_recall jsonb := '[]'::jsonb;
  v_onboarding jsonb := 'null'::jsonb;
  v_saved jsonb := '[]'::jsonb;
  v_blocks jsonb := '[]'::jsonb;
  v_follows jsonb := '[]'::jsonb;
  v_stories jsonb := '[]'::jsonb;
BEGIN
  IF p_owner_id IS NULL THEN
    RAISE EXCEPTION 'Owner identity required' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS u
    WHERE u.id = p_owner_id
      AND u.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Account unavailable' USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.profiles') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(to_jsonb(p), 'null'::jsonb)
      FROM public.profiles AS p
      WHERE p.id = $1
    $q$ INTO v_profile USING p_owner_id;
  END IF;

  IF to_regclass('public.brains') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.created_at DESC, b.id), '[]'::jsonb)
      FROM public.brains AS b
      WHERE b.author_id = $1
    $q$ INTO v_brains USING p_owner_id;
  END IF;

  IF to_regclass('public.brain_nodes') IS NOT NULL AND to_regclass('public.brains') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(n) ORDER BY n.brain_id, n.id), '[]'::jsonb)
      FROM public.brain_nodes AS n
      JOIN public.brains AS b ON b.id = n.brain_id
      WHERE b.author_id = $1
    $q$ INTO v_brain_nodes USING p_owner_id;
  END IF;

  IF to_regclass('public.posts') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC, p.id), '[]'::jsonb)
      FROM public.posts AS p
      WHERE p.user_id = $1
    $q$ INTO v_posts USING p_owner_id;
  END IF;

  IF to_regclass('public.comments') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.created_at DESC, c.id), '[]'::jsonb)
      FROM public.comments AS c
      WHERE c.user_id = $1
    $q$ INTO v_comments USING p_owner_id;
  END IF;

  IF to_regclass('public.stories') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.created_at DESC, s.id), '[]'::jsonb)
      FROM public.stories AS s
      WHERE s.user_id = $1
    $q$ INTO v_stories USING p_owner_id;
  END IF;

  IF to_regclass('public.habits') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY h.id), '[]'::jsonb)
      FROM public.habits AS h
      WHERE h.author_id = $1
    $q$ INTO v_habits USING p_owner_id;
  END IF;

  IF to_regclass('public.skills') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(sk) ORDER BY sk.id), '[]'::jsonb)
      FROM public.skills AS sk
      WHERE sk.author_id = $1
    $q$ INTO v_skills USING p_owner_id;
  END IF;

  IF to_regclass('public.personality_results') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(pr) ORDER BY pr.created_at DESC, pr.id), '[]'::jsonb)
      FROM public.personality_results AS pr
      WHERE pr.user_id = $1
    $q$ INTO v_personality USING p_owner_id;
  END IF;

  IF to_regclass('public.recall_events') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(to_jsonb(re) ORDER BY re.created_at DESC), '[]'::jsonb)
      FROM public.recall_events AS re
      WHERE re.user_id = $1
    $q$ INTO v_recall USING p_owner_id;
  END IF;

  IF to_regclass('public.onboarding') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(to_jsonb(o), 'null'::jsonb)
      FROM public.onboarding AS o
      WHERE o.user_id = $1
    $q$ INTO v_onboarding USING p_owner_id;
  END IF;

  IF to_regclass('public.saved_posts_v1') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(jsonb_build_object('postId', sp.post_id, 'savedAt', sp.saved_at) ORDER BY sp.saved_at DESC, sp.post_id), '[]'::jsonb)
      FROM public.saved_posts_v1 AS sp
      WHERE sp.owner_id = $1
    $q$ INTO v_saved USING p_owner_id;
  END IF;

  -- Strictly outbound blocks only; never expose who blocked the caller.
  IF to_regclass('public.user_blocks') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(jsonb_build_object('blockedUserId', ub.blocked_id, 'createdAt', ub.created_at) ORDER BY ub.created_at DESC, ub.blocked_id), '[]'::jsonb)
      FROM public.user_blocks AS ub
      WHERE ub.blocker_id = $1
    $q$ INTO v_blocks USING p_owner_id;
  END IF;

  IF to_regclass('public.user_follows') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COALESCE(jsonb_agg(jsonb_build_object('followingUserId', uf.following_id) ORDER BY uf.following_id), '[]'::jsonb)
      FROM public.user_follows AS uf
      WHERE uf.follower_id = $1
    $q$ INTO v_follows USING p_owner_id;
  END IF;

  RETURN jsonb_build_object(
    'schemaVersion', 1,
    'ownerId', p_owner_id,
    'exportedAt', now(),
    'profile', v_profile,
    'brains', v_brains,
    'brainNodes', v_brain_nodes,
    'posts', v_posts,
    'comments', v_comments,
    'stories', v_stories,
    'habits', v_habits,
    'skills', v_skills,
    'personalityResults', v_personality,
    'recallEvents', v_recall,
    'onboarding', v_onboarding,
    'savedPosts', v_saved,
    'blockedAccounts', v_blocks,
    'following', v_follows
  );
END;
$export_fn$;

CREATE OR REPLACE FUNCTION public.erase_own_account_v1(
  p_owner_id uuid,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $erase_fn$
DECLARE
  v_existing public.account_erasure_receipts_v1%ROWTYPE;
  v_storage_paths jsonb := '[]'::jsonb;
  v_story_paths text[] := '{}'::text[];
  v_deleted integer := 0;
  v_counts jsonb := '{}'::jsonb;
BEGIN
  IF p_owner_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid erasure request' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('erase_account:' || p_owner_id::text, 0));

  SELECT * INTO v_existing
  FROM public.account_erasure_receipts_v1 AS r
  WHERE r.user_id = p_owner_id AND r.request_id = p_request_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'erased', true,
      'replayed', true,
      'requestId', p_request_id,
      'erasedAt', v_existing.erased_at,
      'storagePaths', v_existing.storage_paths,
      'deletedCounts', v_existing.deleted_counts
    );
  END IF;

  PERFORM 1 FROM auth.users AS u WHERE u.id = p_owner_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account not found' USING ERRCODE = 'P0002';
  END IF;

  IF to_regprocedure('public.feed_erase_points_account(uuid)') IS NOT NULL THEN
    PERFORM public.feed_erase_points_account(p_owner_id);
  END IF;

  IF to_regclass('public.stories') IS NOT NULL THEN
    EXECUTE $collect_stories$
      SELECT COALESCE(array_agg(DISTINCT att->>'path'), '{}'::text[])
      FROM public.stories AS s,
           jsonb_array_elements(COALESCE(s.attachments, '[]'::jsonb)) AS att
      WHERE s.user_id = $1
        AND att->>'path' IS NOT NULL
        AND att->>'path' LIKE ($1::text || '/%')
    $collect_stories$ INTO v_story_paths USING p_owner_id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', 'stories-media', 'path', p)), '[]'::jsonb)
    INTO v_storage_paths
    FROM unnest(v_story_paths) AS p;

    IF array_length(v_story_paths, 1) IS NOT NULL AND to_regclass('public.story_media_delete_outbox') IS NOT NULL THEN
      EXECUTE $queue_media$
        INSERT INTO public.story_media_delete_outbox(object_path)
        SELECT p FROM unnest($1) AS p
        ON CONFLICT DO NOTHING
      $queue_media$ USING v_story_paths;
    END IF;
  END IF;

  IF to_regclass('public.saved_posts_v1') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.saved_posts_v1 WHERE owner_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('savedPosts', v_deleted);
  END IF;

  IF to_regclass('public.user_blocks') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.user_blocks WHERE blocker_id = $1 OR blocked_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('userBlocks', v_deleted);
  END IF;

  IF to_regclass('public.user_follows') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.user_follows WHERE follower_id = $1 OR following_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('userFollows', v_deleted);
  END IF;

  IF to_regclass('public.personality_results') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.personality_results WHERE user_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('personalityResults', v_deleted);
  END IF;

  IF to_regclass('public.recall_events') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.recall_events WHERE user_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('recallEvents', v_deleted);
  END IF;

  IF to_regclass('public.onboarding') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.onboarding WHERE user_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('onboarding', v_deleted);
  END IF;

  IF to_regclass('public.habits') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.habits WHERE author_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('habits', v_deleted);
  END IF;

  IF to_regclass('public.skills') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.skills WHERE author_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('skills', v_deleted);
  END IF;

  IF to_regclass('public.comments') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.comments WHERE user_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('comments', v_deleted);
  END IF;

  IF to_regclass('public.stories') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.stories WHERE user_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('stories', v_deleted);
  END IF;

  IF to_regclass('public.posts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.posts WHERE user_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('posts', v_deleted);
  END IF;

  IF to_regclass('public.brain_nodes') IS NOT NULL AND to_regclass('public.brains') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.brain_nodes WHERE brain_id IN (SELECT id FROM public.brains WHERE author_id = $1)' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('brainNodes', v_deleted);
  END IF;

  IF to_regclass('public.brains') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.brains WHERE author_id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('brains', v_deleted);
  END IF;

  IF to_regclass('public.profiles') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.profiles WHERE id = $1' USING p_owner_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('profiles', v_deleted);
  END IF;

  INSERT INTO public.account_erasure_receipts_v1(user_id, request_id, storage_paths, deleted_counts)
  VALUES (p_owner_id, p_request_id, v_storage_paths, v_counts)
  RETURNING * INTO v_existing;

  RETURN jsonb_build_object(
    'erased', true,
    'replayed', false,
    'requestId', p_request_id,
    'erasedAt', v_existing.erased_at,
    'storagePaths', v_existing.storage_paths,
    'deletedCounts', v_existing.deleted_counts
  );
END;
$erase_fn$;

REVOKE ALL ON FUNCTION public.export_own_account_v1(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.erase_own_account_v1(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.export_own_account_v1(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.erase_own_account_v1(uuid, uuid) TO service_role;

DO $seed_lifecycle_flag$
BEGIN
  IF to_regclass('public.server_feature_flags') IS NOT NULL THEN
    INSERT INTO public.server_feature_flags(name, enabled)
    VALUES ('account_lifecycle_v1', false)
    ON CONFLICT (name) DO NOTHING;
  END IF;
END
$seed_lifecycle_flag$;

COMMIT;
