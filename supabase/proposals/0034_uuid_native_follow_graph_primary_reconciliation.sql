-- PROPOSAL ONLY — primary follow-graph reconciliation.
-- Do not apply until migration provenance is repaired, a primary-derived backup
-- has passed isolated restore, and an owner approves the schema change.
--
-- The observed primary public.user_follows is empty and uses text
-- (follower_id, followee_id). Staging already uses UUID
-- (follower_id, following_id). This proposal archives only an empty legacy
-- table; it aborts if legacy rows or dependencies exist. It never maps or
-- reassigns unverified legacy identities.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION postgres;

DO $$
DECLARE
  v_table oid;
  v_follower_type oid;
  v_followee_type oid;
  v_following_type oid;
  v_rows bigint;
BEGIN
  v_table := to_regclass('public.user_follows');
  IF v_table IS NULL THEN
    RETURN;
  END IF;

  SELECT atttypid INTO v_follower_type
    FROM pg_attribute WHERE attrelid = v_table AND attname = 'follower_id'
      AND attnum > 0 AND NOT attisdropped;
  SELECT atttypid INTO v_followee_type
    FROM pg_attribute WHERE attrelid = v_table AND attname = 'followee_id'
      AND attnum > 0 AND NOT attisdropped;
  SELECT atttypid INTO v_following_type
    FROM pg_attribute WHERE attrelid = v_table AND attname = 'following_id'
      AND attnum > 0 AND NOT attisdropped;

  IF v_follower_type = 'uuid'::regtype AND v_following_type = 'uuid'::regtype THEN
    RETURN;
  END IF;

  IF v_follower_type IS DISTINCT FROM 'text'::regtype
     OR v_followee_type IS DISTINCT FROM 'text'::regtype
     OR v_following_type IS NOT NULL THEN
    RAISE EXCEPTION 'Follow graph preflight failed: unexpected existing user_follows schema';
  END IF;

  EXECUTE 'SELECT count(*) FROM public.user_follows' INTO v_rows;
  IF v_rows <> 0 THEN
    RAISE EXCEPTION 'Follow graph preflight failed: legacy user_follows contains % rows; manual identity reconciliation is required', v_rows;
  END IF;

  IF to_regclass('private.user_follows_text_archive_20261222') IS NOT NULL THEN
    RAISE EXCEPTION 'Follow graph preflight failed: legacy archive destination already exists';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE confrelid = v_table AND conrelid <> v_table AND contype = 'f'
  ) OR EXISTS (
    SELECT 1 FROM pg_depend
     WHERE refclassid = 'pg_class'::regclass
       AND refobjid = v_table
       AND classid = 'pg_rewrite'::regclass
  ) OR EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = v_table AND NOT tgisinternal
  ) OR EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND p.prokind IN ('f', 'p')
       AND p.prosrc ILIKE '%user_follows%'
  ) THEN
    RAISE EXCEPTION 'Follow graph preflight failed: legacy table has dependent objects';
  END IF;

  EXECUTE 'REVOKE ALL ON TABLE public.user_follows FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'ALTER TABLE public.user_follows SET SCHEMA private';
  EXECUTE 'ALTER TABLE private.user_follows RENAME TO user_follows_text_archive_20261222';
  EXECUTE 'REVOKE ALL ON TABLE private.user_follows_text_archive_20261222 FROM PUBLIC, anon, authenticated, service_role';
END
$$;

CREATE TABLE IF NOT EXISTS public.user_follows (
  follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  following_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, following_id),
  CONSTRAINT user_follows_no_self CHECK (follower_id <> following_id)
);

CREATE INDEX IF NOT EXISTS user_follows_following_idx
  ON public.user_follows(following_id, follower_id);

ALTER TABLE public.user_follows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_follows
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.user_follows TO service_role;

CREATE OR REPLACE FUNCTION public.set_user_follow_v1(
  p_follower_id uuid,
  p_following_id uuid,
  p_follow boolean
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  v_exists boolean;
BEGIN
  IF p_follower_id IS NULL OR p_following_id IS NULL OR p_follow IS NULL
     OR p_follower_id = p_following_id THEN
    RAISE EXCEPTION 'Invalid follow request' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_follower_id::text || ':' || p_following_id::text, 0)
  );

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_follower_id)
     OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_following_id) THEN
    RAISE EXCEPTION 'Follow account unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF p_follow THEN
    INSERT INTO public.user_follows(follower_id, following_id)
      VALUES (p_follower_id, p_following_id)
      ON CONFLICT (follower_id, following_id) DO NOTHING;
  ELSE
    DELETE FROM public.user_follows
      WHERE follower_id = p_follower_id
        AND following_id = p_following_id;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_follows
     WHERE follower_id = p_follower_id
       AND following_id = p_following_id
  ) INTO v_exists;

  RETURN jsonb_build_object(
    'followerId', p_follower_id,
    'followingId', p_following_id,
    'isFollowing', v_exists
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_user_follow_v1(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_user_follow_v1(uuid, uuid, boolean)
  TO service_role;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('following_feed_v1', false)
ON CONFLICT (name) DO NOTHING;

COMMIT;
