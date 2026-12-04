-- Shared Stories metadata and private media storage.
-- Renumbered to 0034 because 0029–0033 are already applied release hardening migrations.
-- The browser never writes story rows or storage objects directly. The API
-- authenticates Firebase, resolves a mapped Supabase UUID, and authorizes all
-- reads/writes using service_role. Legacy IndexedDB stories are not imported
-- automatically because their owners may be missing or unverified.

CREATE TABLE IF NOT EXISTS public.stories (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{1,120}$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  author_name text NOT NULL CHECK (char_length(author_name) BETWEEN 1 AND 80),
  author_avatar text,
  story_type text NOT NULL CHECK (story_type IN ('note','media')),
  content text NOT NULL DEFAULT '' CHECK (char_length(content) <= 10000),
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(attachments)='array' AND jsonb_array_length(attachments) <= 10),
  brain_id text,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  CHECK (expires_at > created_at),
  CHECK (char_length(content) > 0 OR jsonb_array_length(attachments) > 0)
);

CREATE INDEX IF NOT EXISTS stories_public_expiry_created_idx
  ON public.stories(visibility, expires_at DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS stories_owner_created_idx
  ON public.stories(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.story_views (
  story_id text NOT NULL REFERENCES public.stories(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(story_id, viewer_id)
);

CREATE INDEX IF NOT EXISTS story_views_viewer_idx
  ON public.story_views(viewer_id, viewed_at DESC);

ALTER TABLE public.stories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.story_views ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.stories, public.story_views
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stories, public.story_views
  TO service_role;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES (
  'stories-media',
  'stories-media',
  false,
  10485760,
  ARRAY['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm','application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET public=false,
    file_size_limit=EXCLUDED.file_size_limit,
    allowed_mime_types=EXCLUDED.allowed_mime_types;

INSERT INTO public.server_feature_flags(name,enabled)
VALUES ('shared_stories_v1',false)
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.mark_story_view_v1(
  p_story_id text,
  p_viewer_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF p_story_id IS NULL OR p_story_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_viewer_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Story view' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.stories
    WHERE id=p_story_id AND expires_at > now() AND visibility='public'
  ) THEN
    RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.story_views(story_id,viewer_id)
  VALUES(p_story_id,p_viewer_id)
  ON CONFLICT(story_id,viewer_id) DO NOTHING;
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_story_view_v1(text,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_story_view_v1(text,uuid) TO service_role;

     OR p_viewer_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Story view' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.stories
    WHERE id=p_story_id AND expires_at > now() AND visibility='public'
  ) THEN
    RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.story_views(story_id,viewer_id)
  VALUES(p_story_id,p_viewer_id)
  ON CONFLICT(story_id,viewer_id) DO NOTHING;
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_story_view_v1(text,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_story_view_v1(text,uuid) TO service_role;
