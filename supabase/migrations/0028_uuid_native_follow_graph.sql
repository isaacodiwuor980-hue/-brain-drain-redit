-- UUID-native follow graph for the Supabase application backend.
-- Verified Supabase Auth user UUIDs are the canonical graph endpoints; the API
-- validates the Supabase JWT and passes the authenticated UUID to this RPC.
-- Existing device-only/legacy follows are not imported without proven owners.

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
