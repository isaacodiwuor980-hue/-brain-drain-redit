-- Circle settings RPC used by PATCH /api/communities/:id/settings.
-- Authorization accepts the active steward or an active Owner/Co-Owner assignment.
-- Forward-only migration. The shared Circle release gates remain default-off;
-- this migration does not enable the feature or modify connected databases.
--
-- This intentionally uses the existing Circle membership role model. It does
-- not create or mutate the separate Circle administration hierarchy.

BEGIN;

-- The original communities table predates updated_at; add it explicitly so
-- this RPC is valid on databases upgraded through the supported migration chain.
ALTER TABLE public.communities
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE OR REPLACE FUNCTION public.update_community_admin_v1(
  p_community_id text,
  p_actor_id uuid,
  p_name text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_tags text[] DEFAULT NULL,
  p_privacy text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $circle_settings$
DECLARE
  v_changed integer;
  v_admin_allowed boolean := false;
BEGIN
  IF p_community_id IS NULL
     OR p_community_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_actor_id IS NULL
     OR (p_name IS NULL AND p_description IS NULL AND p_tags IS NULL AND p_privacy IS NULL)
     OR (p_name IS NOT NULL AND length(btrim(p_name)) NOT BETWEEN 3 AND 60)
     OR (p_description IS NOT NULL AND length(p_description) > 2000)
     OR (p_privacy IS NOT NULL AND p_privacy NOT IN ('public', 'restricted')) THEN
    RAISE EXCEPTION 'Invalid Circle settings' USING ERRCODE = '22023';
  END IF;

  IF p_tags IS NOT NULL THEN
    IF cardinality(p_tags) > 2
       OR array_position(p_tags, NULL) IS NOT NULL
       OR (SELECT count(DISTINCT tag_value) FROM unnest(p_tags) AS tags(tag_value)) <> cardinality(p_tags)
       OR EXISTS (
         SELECT 1
         FROM unnest(p_tags) AS tag
         WHERE tag <> lower(btrim(tag))
            OR tag NOT IN (
              'accountability', 'ai', 'art', 'books', 'business', 'career',
              'coding', 'design', 'education', 'finance', 'fitness', 'gamedev',
              'health', 'language', 'music', 'parenting', 'philosophy',
              'productivity', 'research', 'science', 'startups', 'students',
              'writing'
            )
       ) THEN
      RAISE EXCEPTION 'Invalid Circle tags' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Serialize settings writes with membership/ownership changes, then verify
  -- the caller is still an active steward in the existing role system.
  PERFORM 1
  FROM public.communities AS circle
  WHERE circle.id = p_community_id
    AND circle.is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.community_members AS membership
    WHERE membership.community_id = p_community_id
      AND membership.user_id = p_actor_id
      AND membership.membership_status = 'active'
      AND membership.role = 'steward'
  ) THEN
    -- The governance table is introduced by the immediately following
    -- migration. Keep this migration independently executable: before that
    -- table exists, only the existing active steward is authorized.
    IF to_regclass('public.community_admin_assignments') IS NOT NULL THEN
      EXECUTE $admin_check$
        SELECT EXISTS (
          SELECT 1
          FROM public.community_admin_assignments AS assignment
          JOIN public.community_members AS membership
            ON membership.community_id = assignment.community_id
           AND membership.user_id = assignment.user_id
           AND membership.membership_status = 'active'
          WHERE assignment.community_id = $1
            AND assignment.user_id = $2
            AND assignment.admin_role IN ('owner', 'co_owner')
            AND assignment.revoked_at IS NULL
        )
      $admin_check$
      INTO v_admin_allowed
      USING p_community_id, p_actor_id;
    END IF;

    IF NOT v_admin_allowed THEN
      RETURN false;
    END IF;
  END IF;

  UPDATE public.communities
  SET name = COALESCE(btrim(p_name), name),
      description = COALESCE(p_description, description),
      tags = COALESCE(p_tags, tags),
      privacy = COALESCE(p_privacy, privacy),
      updated_at = now()
  WHERE id = p_community_id;

  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed = 1;
END;
$circle_settings$;

REVOKE ALL ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_community_admin_v1(text, uuid, text, text, text[], text)
  TO service_role;

COMMIT;
