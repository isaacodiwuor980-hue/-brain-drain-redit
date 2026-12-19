-- Keep profile counters consistent with the UUID-native user_follows graph.
-- This migration deliberately refuses the legacy TEXT/followee_id schema.
-- It does not move, rename, cast, or delete follow records.

BEGIN;

DO $$
DECLARE
  v_table_owner text;
  v_rls_enabled boolean;
  v_follower_type oid;
  v_following_type oid;
  v_follower_count_type oid;
  v_following_count_type oid;
  v_rpc_is_definer boolean;
  v_rpc_owner text;
BEGIN
  IF to_regclass('public.user_follows') IS NULL
     OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 requires public.user_follows and public.profiles';
  END IF;

  SELECT pg_get_userbyid(c.relowner), c.relrowsecurity
    INTO v_table_owner, v_rls_enabled
    FROM pg_class c
   WHERE c.oid = 'public.user_follows'::regclass;

  IF v_table_owner IS DISTINCT FROM 'postgres' OR v_rls_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 requires a postgres-owned RLS-protected user_follows table';
  END IF;

  SELECT a.atttypid
    INTO v_follower_type
    FROM pg_attribute a
   WHERE a.attrelid = 'public.user_follows'::regclass
     AND a.attname = 'follower_id'
     AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.atttypid
    INTO v_following_type
    FROM pg_attribute a
   WHERE a.attrelid = 'public.user_follows'::regclass
     AND a.attname = 'following_id'
     AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_follower_type IS DISTINCT FROM 'uuid'::regtype
     OR v_following_type IS DISTINCT FROM 'uuid'::regtype THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 requires UUID follower_id/following_id; legacy or differently shaped follow graphs must be reconciled separately';
  END IF;

  SELECT a.atttypid
    INTO v_follower_count_type
    FROM pg_attribute a
   WHERE a.attrelid = 'public.profiles'::regclass
     AND a.attname = 'follower_count'
     AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.atttypid
    INTO v_following_count_type
    FROM pg_attribute a
   WHERE a.attrelid = 'public.profiles'::regclass
     AND a.attname = 'following_count'
     AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_follower_count_type IS DISTINCT FROM 'integer'::regtype
     OR v_following_count_type IS DISTINCT FROM 'integer'::regtype THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 requires integer profile follower_count/following_count columns';
  END IF;

  SELECT p.prosecdef, pg_get_userbyid(p.proowner)
    INTO v_rpc_is_definer, v_rpc_owner
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.set_user_follow_v1(uuid,uuid,boolean)');

  IF v_rpc_is_definer IS DISTINCT FROM true OR v_rpc_owner IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 requires the reviewed postgres-owned SECURITY DEFINER set_user_follow_v1 RPC';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM information_schema.role_table_grants
     WHERE table_schema = 'public'
       AND table_name = 'user_follows'
       AND grantee IN ('anon', 'authenticated')
       AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
  ) THEN
    RAISE EXCEPTION 'user_follows_count_sync_v1 refuses browser-role table grants on user_follows';
  END IF;
END $$;

-- Repair any historical counter drift from the authoritative UUID graph.
UPDATE public.profiles AS p
   SET follower_count = (
         SELECT count(*)::integer
           FROM public.user_follows uf
          WHERE uf.following_id = p.id
       ),
       following_count = (
         SELECT count(*)::integer
           FROM public.user_follows uf
          WHERE uf.follower_id = p.id
       )
 WHERE p.follower_count IS DISTINCT FROM (
         SELECT count(*)::integer
           FROM public.user_follows uf
          WHERE uf.following_id = p.id
       )
    OR p.following_count IS DISTINCT FROM (
         SELECT count(*)::integer
           FROM public.user_follows uf
          WHERE uf.follower_id = p.id
       );

CREATE OR REPLACE FUNCTION public.sync_user_follow_counts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  follower uuid;
  following uuid;
  first_id uuid;
  second_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    follower := OLD.follower_id;
    following := OLD.following_id;
  ELSE
    follower := NEW.follower_id;
    following := NEW.following_id;
  END IF;

  -- Lock both endpoint profiles in deterministic order to serialize concurrent
  -- count recomputations and avoid a two-endpoint lock-order deadlock.
  IF follower IS NOT NULL AND following IS NOT NULL THEN
    IF follower < following THEN
      first_id := follower;
      second_id := following;
    ELSE
      first_id := following;
      second_id := follower;
    END IF;
  ELSIF follower IS NOT NULL THEN
    first_id := follower;
  ELSE
    first_id := following;
  END IF;

  IF first_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('user_follow_counts:' || first_id::text, 0)
    );
  END IF;
  IF second_id IS NOT NULL AND second_id <> first_id THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('user_follow_counts:' || second_id::text, 0)
    );
  END IF;

  -- Recompute from graph rows rather than incrementing/decrementing so retries
  -- and repeated deletes cannot accumulate counter drift.
  IF follower IS NOT NULL THEN
    UPDATE public.profiles
       SET following_count = (
             SELECT count(*)::integer
               FROM public.user_follows
              WHERE follower_id = follower
           )
     WHERE id = follower;
  END IF;

  IF following IS NOT NULL THEN
    UPDATE public.profiles
       SET follower_count = (
             SELECT count(*)::integer
               FROM public.user_follows
              WHERE following_id = following
           )
     WHERE id = following;
  END IF;

  RETURN NULL;
END;
$function$;

-- Trigger execution does not require browser or service-role direct EXECUTE.
-- The migration runner (postgres) owns the function and creates the trigger.
REVOKE ALL ON FUNCTION public.sync_user_follow_counts()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS user_follow_counts_sync ON public.user_follows;
CREATE TRIGGER user_follow_counts_sync
  AFTER INSERT OR DELETE ON public.user_follows
  FOR EACH ROW EXECUTE FUNCTION public.sync_user_follow_counts();

COMMIT;
