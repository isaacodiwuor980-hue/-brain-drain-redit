-- Server-owned public post creation receipts. The receipt outlives deletion of a
-- post so a late/offline retry cannot resurrect content that a moderator or
-- owner deleted. Receipts are removed automatically with the auth user.
INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_posts_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.post_creation_receipts (
  post_id text PRIMARY KEY CHECK (post_id ~ '^[A-Za-z0-9_-]{1,120}$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  fingerprint text,
  state text NOT NULL CHECK (state IN ('created', 'deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT post_creation_receipts_state_check CHECK (
    (state = 'created' AND fingerprint ~ '^[0-9a-f]{64}$' AND deleted_at IS NULL)
    OR
    (state = 'deleted' AND fingerprint IS NULL AND deleted_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS post_creation_receipts_user_id_idx
  ON public.post_creation_receipts(user_id);

ALTER TABLE public.post_creation_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_creation_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.tombstone_deleted_post_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $func$
BEGIN
  UPDATE public.post_creation_receipts
  SET state = 'deleted',
      fingerprint = NULL,
      deleted_at = now()
  WHERE post_id = OLD.id
    AND user_id = OLD.user_id
    AND state = 'created';
  RETURN OLD;
END;
$func$;

REVOKE ALL ON FUNCTION public.tombstone_deleted_post_v1() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS posts_tombstone_creation_receipt ON public.posts;
CREATE TRIGGER posts_tombstone_creation_receipt
AFTER DELETE ON public.posts
FOR EACH ROW
EXECUTE FUNCTION public.tombstone_deleted_post_v1();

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
