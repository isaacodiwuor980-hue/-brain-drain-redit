-- PROPOSAL ONLY — do not apply.
--
-- AUTHZ-04: Server-authoritative bilateral user block API RPCs.
-- Wraps `public.user_blocks` (created in 20261213170000) in fail-closed
-- SECURITY DEFINER functions executable only by service_role.
-- Blocking severs mutual follow edges atomically in the same transaction.
-- `list_user_blocks_v1` returns only accounts blocked BY the caller and never
-- discloses inbound blocks ("who blocked me").

BEGIN;

CREATE TABLE IF NOT EXISTS public.user_blocks (
  blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CONSTRAINT user_blocks_not_self_v1_check CHECK (blocker_id <> blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked_blocker_v1
  ON public.user_blocks (blocked_id, blocker_id);

ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_blocks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.user_blocks TO service_role;

CREATE OR REPLACE FUNCTION public.set_user_block_v1(
  p_blocker_id uuid,
  p_blocked_id uuid,
  p_blocked boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $set_block$
DECLARE
  v_created_at timestamptz;
BEGIN
  IF p_blocker_id IS NULL OR p_blocked_id IS NULL OR p_blocked IS NULL
     OR p_blocker_id = p_blocked_id THEN
    RAISE EXCEPTION 'Invalid block request' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('user_block:' || p_blocker_id::text || ':' || p_blocked_id::text, 0)
  );

  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS u
    WHERE u.id = p_blocker_id
      AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until <= now())
  ) THEN
    RAISE EXCEPTION 'Blocker account unavailable' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS u
    WHERE u.id = p_blocked_id
      AND u.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Target account not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_blocked THEN
    INSERT INTO public.user_blocks(blocker_id, blocked_id)
    VALUES (p_blocker_id, p_blocked_id)
    ON CONFLICT (blocker_id, blocked_id) DO NOTHING;

    IF to_regclass('public.user_follows') IS NOT NULL THEN
      EXECUTE $unfollow$
        DELETE FROM public.user_follows
        WHERE (follower_id = $1 AND following_id = $2)
           OR (follower_id = $2 AND following_id = $1)
      $unfollow$ USING p_blocker_id, p_blocked_id;
    END IF;

    SELECT b.created_at INTO v_created_at
    FROM public.user_blocks AS b
    WHERE b.blocker_id = p_blocker_id AND b.blocked_id = p_blocked_id;
  ELSE
    DELETE FROM public.user_blocks
    WHERE blocker_id = p_blocker_id AND blocked_id = p_blocked_id;
    v_created_at := NULL;
  END IF;

  RETURN jsonb_build_object(
    'blockerId', p_blocker_id,
    'blockedId', p_blocked_id,
    'isBlocked', v_created_at IS NOT NULL,
    'blockedAt', v_created_at
  );
END;
$set_block$;

CREATE OR REPLACE FUNCTION public.list_user_blocks_v1(
  p_blocker_id uuid,
  p_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $list_blocks$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
  v_rows jsonb;
BEGIN
  IF p_blocker_id IS NULL THEN
    RAISE EXCEPTION 'Blocker identity required' USING ERRCODE = '22023';
  END IF;

  IF to_regclass('public.profiles') IS NOT NULL THEN
    SELECT COALESCE(
      jsonb_agg(row_to_json(entry) ORDER BY entry.blocked_at DESC, entry.user_id),
      '[]'::jsonb
    )
    INTO v_rows
    FROM (
      SELECT
        b.blocked_id AS user_id,
        p.username,
        p.display_name,
        p.avatar_url,
        b.created_at AS blocked_at
      FROM public.user_blocks AS b
      LEFT JOIN public.profiles AS p ON p.id = b.blocked_id
      WHERE b.blocker_id = p_blocker_id
      ORDER BY b.created_at DESC, b.blocked_id
      LIMIT v_limit
    ) AS entry;
  ELSE
    SELECT COALESCE(
      jsonb_agg(row_to_json(entry) ORDER BY entry.blocked_at DESC, entry.user_id),
      '[]'::jsonb
    )
    INTO v_rows
    FROM (
      SELECT
        b.blocked_id AS user_id,
        NULL::text AS username,
        NULL::text AS display_name,
        NULL::text AS avatar_url,
        b.created_at AS blocked_at
      FROM public.user_blocks AS b
      WHERE b.blocker_id = p_blocker_id
      ORDER BY b.created_at DESC, b.blocked_id
      LIMIT v_limit
    ) AS entry;
  END IF;

  RETURN COALESCE(v_rows, '[]'::jsonb);
END;
$list_blocks$;

REVOKE ALL ON FUNCTION public.set_user_block_v1(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_user_blocks_v1(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_user_block_v1(uuid, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_user_blocks_v1(uuid, integer) TO service_role;

DO $seed_block_flag$
BEGIN
  IF to_regclass('public.server_feature_flags') IS NOT NULL THEN
    INSERT INTO public.server_feature_flags(name, enabled)
    VALUES ('user_blocks_v1', false)
    ON CONFLICT (name) DO NOTHING;
  END IF;
END
$seed_block_flag$;

COMMIT;
