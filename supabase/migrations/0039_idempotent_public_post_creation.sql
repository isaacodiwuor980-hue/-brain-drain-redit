-- Server-owned, timestamped and retry-safe public post creation.
INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_posts_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.create_public_post_idempotent_v1(
  p_post_id text,
  p_user_id uuid,
  p_topic_id text,
  p_content text,
  p_tags text[],
  p_post_type text,
  p_event jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  saved public.posts%ROWTYPE;
  inserted_count integer;
BEGIN
  IF p_post_id IS NULL OR p_post_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_user_id IS NULL
     OR p_topic_id IS NULL OR p_topic_id !~ '^[A-Za-z0-9_-]{1,80}$'
     OR p_content IS NULL OR length(btrim(p_content)) NOT BETWEEN 1 AND 10000
     OR p_tags IS NULL OR cardinality(p_tags) > 10
     OR array_position(p_tags, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM unnest(p_tags) AS tag WHERE length(btrim(tag)) NOT BETWEEN 1 AND 40)
     OR p_post_type IS NULL OR p_post_type NOT IN ('post', 'question', 'answer')
     OR (p_event IS NOT NULL AND jsonb_typeof(p_event) <> 'object')
  THEN
    RAISE EXCEPTION 'Invalid public post data' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.posts (
    id, user_id, topic_id, content, tags, post_type, event,
    media_urls, brain_id, created_at
  )
  VALUES (
    p_post_id, p_user_id, p_topic_id, btrim(p_content), p_tags, p_post_type,
    p_event, ARRAY[]::text[], NULL, now()
  )
  ON CONFLICT (id) DO NOTHING;

  GET DIAGNOSTICS inserted_count = ROW_COUNT;

  SELECT * INTO saved
  FROM public.posts
  WHERE id = p_post_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post could not be created or verified' USING ERRCODE = 'P0002';
  END IF;

  IF saved.user_id <> p_user_id
     OR saved.topic_id <> p_topic_id
     OR saved.content <> btrim(p_content)
     OR saved.tags <> p_tags
     OR saved.post_type <> p_post_type
     OR saved.event IS DISTINCT FROM p_event
     OR cardinality(saved.media_urls) <> 0
     OR saved.brain_id IS NOT NULL
  THEN
    RAISE EXCEPTION 'Post ID already belongs to a different payload' USING ERRCODE = '23505';
  END IF;

  RETURN to_jsonb(saved) || jsonb_build_object('replayed', inserted_count = 0);
END;
$func$;

REVOKE ALL ON FUNCTION public.create_public_post_idempotent_v1(text,uuid,text,text,text[],text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_public_post_idempotent_v1(text,uuid,text,text,text[],text,jsonb) TO service_role;
