-- Keep Circle membership exit and ownership transfer available while
-- Circle discovery/joining are source-disabled.
--
-- Primary still has the legacy owner/admin/moderator/member schema and lacks
-- these RPCs. Staging already has the newer steward/contributor + membership
-- status implementations; preserve those bodies. The functions are
-- service_role-only because the API server authenticates the caller and passes
-- the verified Supabase UUID. The browser never receives the service-role key.
--
-- The primary community_member_count_sync trigger maintains member_count.
-- These functions intentionally do not update that counter manually.

BEGIN;

DO $migration$
BEGIN
  IF pg_catalog.to_regprocedure('public.leave_community_v1(text,uuid)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION public.leave_community_v1(p_community_id text, p_user_id uuid)
      RETURNS text
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = pg_catalog, public
      AS $function$
      DECLARE v_role text;
      BEGIN
        IF p_community_id IS NULL
          OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
          OR p_user_id IS NULL THEN
          RAISE EXCEPTION 'Invalid Circle membership request' USING ERRCODE = '22023';
        END IF;

        PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
        IF NOT FOUND THEN RETURN 'not_found'; END IF;

        SELECT role INTO v_role
        FROM public.community_members
        WHERE community_id = p_community_id AND user_id = p_user_id
        FOR UPDATE;
        IF NOT FOUND THEN RETURN 'not_member'; END IF;

        IF v_role IN ('owner', 'steward') THEN
          RETURN 'steward_transfer_required';
        END IF;

        DELETE FROM public.community_members
        WHERE community_id = p_community_id AND user_id = p_user_id;
        RETURN 'left';
      END;
      $function$;
    $create$;
  END IF;

  IF pg_catalog.to_regprocedure('public.transfer_community_stewardship_v1(text,uuid,uuid)') IS NULL THEN
    EXECUTE $create$
      CREATE FUNCTION public.transfer_community_stewardship_v1(
        p_community_id text, p_actor_id uuid, p_member_id uuid
      )
      RETURNS boolean
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = pg_catalog, public
      AS $function$
      DECLARE
        v_actor_role text;
        v_target_role text;
      BEGIN
        IF p_community_id IS NULL
          OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
          OR p_actor_id IS NULL
          OR p_member_id IS NULL
          OR p_actor_id = p_member_id THEN
          RETURN false;
        END IF;

        PERFORM 1 FROM public.communities WHERE id = p_community_id FOR UPDATE;
        IF NOT FOUND THEN RETURN false; END IF;

        -- Lock both memberships in a stable order to avoid transfer deadlocks.
        PERFORM 1
        FROM public.community_members
        WHERE community_id = p_community_id AND user_id IN (p_actor_id, p_member_id)
        ORDER BY user_id
        FOR UPDATE;

        SELECT role INTO v_actor_role
        FROM public.community_members
        WHERE community_id = p_community_id AND user_id = p_actor_id;

        SELECT role INTO v_target_role
        FROM public.community_members
        WHERE community_id = p_community_id AND user_id = p_member_id;

        IF v_actor_role IS DISTINCT FROM 'owner'
          OR v_target_role IS NULL
          OR v_target_role = 'owner' THEN
          RETURN false;
        END IF;

        UPDATE public.community_members SET role = 'admin'
        WHERE community_id = p_community_id AND user_id = p_actor_id;

        UPDATE public.community_members SET role = 'owner'
        WHERE community_id = p_community_id AND user_id = p_member_id;

        UPDATE public.communities SET created_by = p_member_id
        WHERE id = p_community_id;

        RETURN true;
      END;
      $function$;
    $create$;
  END IF;
END
$migration$;

REVOKE ALL ON FUNCTION public.leave_community_v1(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.leave_community_v1(text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.transfer_community_stewardship_v1(text, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transfer_community_stewardship_v1(text, uuid, uuid)
  TO service_role;

COMMIT;
