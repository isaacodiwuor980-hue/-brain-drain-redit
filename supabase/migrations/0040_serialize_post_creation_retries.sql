-- Serialize retries for a given post ID before checking its durable receipt.
-- This prevents simultaneous first writes from racing on the receipt primary key.
CREATE OR REPLACE FUNCTION public.create_public_post_idempotent_v1(
  p_post_id text,
  p_user_id uuid,
  p_topic_id text,
  p_content text,
  p_tags text[],
  p_post_type text,
  p_event jsonb,
  p_fingerprint text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $func$
DECLARE
  saved public.posts%ROWTYPE;
  receipt public.post_creation_receipts%ROWTYPE;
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
     OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$'
  THEN
    RAISE EXCEPTION 'Invalid public post data' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_post_id, 0));

  SELECT * INTO receipt
  FROM public.post_creation_receipts
  WHERE post_id = p_post_id
  FOR UPDATE;

  IF FOUND THEN
    IF receipt.user_id <> p_user_id
       OR receipt.state <> 'created'
       OR receipt.fingerprint IS DISTINCT FROM p_fingerprint
    THEN
      RAISE EXCEPTION 'Post ID has already been consumed' USING ERRCODE = '23505';
    END IF;

    SELECT * INTO saved FROM public.posts WHERE id = p_post_id;
    IF NOT FOUND OR saved.user_id <> p_user_id THEN
      RAISE EXCEPTION 'Post creation receipt does not match a live post' USING ERRCODE = '23505';
    END IF;

    RETURN to_jsonb(saved) || jsonb_build_object('replayed', true);
  END IF;

  INSERT INTO public.post_creation_receipts(post_id, user_id, fingerprint, state)
  VALUES (p_post_id, p_user_id, p_fingerprint, 'created');

  INSERT INTO public.posts (
    id, user_id, topic_id, content, tags, post_type, event,
    media_urls, brain_id, created_at
  )
  VALUES (
    p_post_id, p_user_id, p_topic_id, btrim(p_content), p_tags, p_post_type,
    p_event, ARRAY[]::text[], NULL, now()
  )
  RETURNING * INTO saved;

  RETURN to_jsonb(saved) || jsonb_build_object('replayed', false);
END;
$func$;

REVOKE ALL ON FUNCTION public.create_public_post_idempotent_v1(text,uuid,text,text,text[],text,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_public_post_idempotent_v1(text,uuid,text,text,text[],text,jsonb,text) TO service_role;
