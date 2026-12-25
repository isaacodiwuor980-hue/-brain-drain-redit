-- PROPOSAL ONLY — DO NOT APPLY UNREVIEWED.
-- Phase 2 Circle Parity: Ordered Circle rules, media/files/guides/pins, and
-- lease-claimed scheduled posts. Fails closed via service_role-only RPCs and
-- shared_community_content_v1.

INSERT INTO public.server_feature_flags (name, enabled)
VALUES ('shared_community_content_v1', false)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.community_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  sort_order integer NOT NULL CHECK (sort_order BETWEEN 1 AND 50),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1500),
  version integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, sort_order)
);

CREATE TABLE IF NOT EXISTS public.community_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  uploader_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  media_kind text NOT NULL CHECK (media_kind IN ('file', 'photo')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  storage_bucket text NOT NULL CHECK (storage_bucket IN ('circle-files', 'circle-photos')),
  storage_path text NOT NULL CHECK (length(btrim(storage_path)) BETWEEN 3 AND 400),
  mime_type text NOT NULL CHECK (length(btrim(mime_type)) BETWEEN 3 AND 120),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 26214400),
  sha256_hex text NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  is_pinned boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, storage_bucket, storage_path)
);

CREATE UNIQUE INDEX IF NOT EXISTS community_files_req_uidx
  ON public.community_files (community_id, uploader_id, request_id)
  WHERE uploader_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS community_files_list_idx
  ON public.community_files (community_id, media_kind, is_pinned DESC, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.community_guides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  sort_order integer NOT NULL CHECK (sort_order BETWEEN 1 AND 50),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 120),
  summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 2000),
  post_ids text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(post_ids) <= 50),
  is_featured boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, sort_order)
);

CREATE TABLE IF NOT EXISTS public.community_scheduled_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text CHECK (title IS NULL OR length(btrim(title)) BETWEEN 1 AND 160),
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 10000),
  scheduled_for timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'claimed', 'published', 'cancelled', 'dead_letter')),
  lease_owner text,
  lease_expires_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0,
  published_post_id text,
  last_error text,
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS community_scheduled_posts_req_uidx
  ON public.community_scheduled_posts (community_id, author_id, request_id);
CREATE INDEX IF NOT EXISTS community_scheduled_posts_due_idx
  ON public.community_scheduled_posts (status, scheduled_for)
  WHERE status IN ('scheduled', 'claimed');

REVOKE ALL ON TABLE public.community_rules FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_files FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_guides FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.community_scheduled_posts FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.community_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_guides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_scheduled_posts ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.upsert_community_rule_v1(
  p_community_id text,
  p_actor_id uuid,
  p_sort_order integer,
  p_title text,
  p_description text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL
     OR p_sort_order NOT BETWEEN 1 AND 50
     OR length(btrim(coalesce(p_title, ''))) NOT BETWEEN 3 AND 120
     OR length(coalesce(p_description, '')) > 1500 THEN
    RAISE EXCEPTION 'Invalid Circle rule' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_content_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle content features are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Circle content management capability required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.community_rules (
    community_id, sort_order, title, description, created_by, updated_by
  )
  VALUES (
    p_community_id, p_sort_order, btrim(p_title), coalesce(p_description, ''), p_actor_id, p_actor_id
  )
  ON CONFLICT (community_id, sort_order) DO UPDATE
    SET title = EXCLUDED.title,
        description = EXCLUDED.description,
        is_active = true,
        version = public.community_rules.version + 1,
        updated_by = p_actor_id,
        updated_at = now()
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.upsert_community_rule_v1(text, uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_community_rule_v1(text, uuid, integer, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.list_community_rules_v1(
  p_community_id text,
  p_actor_id uuid
)
RETURNS TABLE (
  rule_id uuid,
  sort_order integer,
  title text,
  description text,
  version integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_privacy text;
BEGIN
  IF p_community_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle ID' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_content_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle content features are disabled' USING ERRCODE = '42501';
  END IF;

  SELECT privacy INTO v_privacy FROM public.communities WHERE id = p_community_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Circle not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_privacy = 'private' AND NOT EXISTS (
    SELECT 1 FROM public.community_members WHERE community_id = p_community_id AND user_id = p_actor_id AND membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT r.id, r.sort_order, r.title, r.description, r.version
  FROM public.community_rules AS r
  WHERE r.community_id = p_community_id AND r.is_active = true
  ORDER BY r.sort_order ASC;
END;
$fn$;

REVOKE ALL ON FUNCTION public.list_community_rules_v1(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_community_rules_v1(text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.register_community_media_v1(
  p_community_id text,
  p_actor_id uuid,
  p_media_kind text,
  p_title text,
  p_description text,
  p_storage_bucket text,
  p_storage_path text,
  p_mime_type text,
  p_size_bytes bigint,
  p_sha256_hex text,
  p_is_pinned boolean,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS TABLE (
  media_id uuid,
  media_kind text,
  storage_path text,
  is_pinned boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_existing public.community_files%ROWTYPE;
  v_created public.community_files%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_request_id IS NULL
     OR p_media_kind NOT IN ('file', 'photo')
     OR (p_media_kind = 'file' AND p_storage_bucket <> 'circle-files')
     OR (p_media_kind = 'photo' AND p_storage_bucket <> 'circle-photos')
     OR length(btrim(coalesce(p_title, ''))) NOT BETWEEN 1 AND 160
     OR length(coalesce(p_description, '')) > 1000
     OR length(btrim(coalesce(p_storage_path, ''))) NOT BETWEEN 3 AND 400
     OR p_storage_path LIKE '%..%'
     OR p_storage_path !~ ('^' || p_community_id || '/')
     OR p_size_bytes NOT BETWEEN 1 AND 26214400
     OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64}$'
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid Circle media item' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_content_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle content features are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members AS m
    WHERE m.community_id = p_community_id AND m.user_id = p_actor_id AND m.membership_status = 'active'
      AND m.role IN ('steward', 'curator', 'contributor')
      AND NOT EXISTS (
        SELECT 1 FROM public.community_member_bans AS b
        WHERE b.community_id = p_community_id AND b.user_id = p_actor_id
          AND b.revoked_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())
      )
  ) THEN
    RAISE EXCEPTION 'Contributor membership required' USING ERRCODE = '42501';
  END IF;

  IF coalesce(p_is_pinned, false) AND NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Moderation capability required to pin media' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing FROM public.community_files
  WHERE community_id = p_community_id AND uploader_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.request_fingerprint <> p_request_fingerprint THEN
      RAISE EXCEPTION 'Media upload idempotency conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_existing.media_kind, v_existing.storage_path, v_existing.is_pinned, v_existing.created_at;
    RETURN;
  END IF;

  INSERT INTO public.community_files (
    community_id, uploader_id, media_kind, title, description, storage_bucket,
    storage_path, mime_type, size_bytes, sha256_hex, is_pinned, request_id, request_fingerprint
  )
  VALUES (
    p_community_id, p_actor_id, p_media_kind, btrim(p_title), coalesce(p_description, ''),
    p_storage_bucket, btrim(p_storage_path), btrim(p_mime_type), p_size_bytes, p_sha256_hex,
    coalesce(p_is_pinned, false), p_request_id, p_request_fingerprint
  )
  RETURNING * INTO v_created;

  RETURN QUERY SELECT v_created.id, v_created.media_kind, v_created.storage_path, v_created.is_pinned, v_created.created_at;
END;
$fn$;

REVOKE ALL ON FUNCTION public.register_community_media_v1(text, uuid, text, text, text, text, text, text, bigint, text, boolean, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_community_media_v1(text, uuid, text, text, text, text, text, text, bigint, text, boolean, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.list_community_media_v1(
  p_community_id text,
  p_actor_id uuid,
  p_media_kind text DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  media_id uuid,
  media_kind text,
  title text,
  description text,
  storage_path text,
  mime_type text,
  size_bytes bigint,
  is_pinned boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Circle media query' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_content_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle content features are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.community_members WHERE community_id = p_community_id AND user_id = p_actor_id AND membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active Circle membership required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT f.id, f.media_kind, f.title, f.description, f.storage_path, f.mime_type, f.size_bytes, f.is_pinned, f.created_at
  FROM public.community_files AS f
  WHERE f.community_id = p_community_id AND f.deleted_at IS NULL
    AND (p_media_kind IS NULL OR f.media_kind = p_media_kind)
  ORDER BY f.is_pinned DESC, f.created_at DESC
  LIMIT LEAST(GREATEST(coalesce(p_limit, 50), 1), 50);
END;
$fn$;

REVOKE ALL ON FUNCTION public.list_community_media_v1(text, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_community_media_v1(text, uuid, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.delete_community_media_v1(
  p_community_id text,
  p_actor_id uuid,
  p_media_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_row public.community_files%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_media_id IS NULL THEN
    RAISE EXCEPTION 'Invalid media deletion' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_content_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle content features are disabled' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.community_files
  WHERE id = p_media_id AND community_id = p_community_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF v_row.uploader_id <> p_actor_id AND NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Uploader or content moderator required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.community_files SET deleted_at = now() WHERE id = p_media_id;
  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.delete_community_media_v1(text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_community_media_v1(text, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.schedule_community_post_v1(
  p_community_id text,
  p_actor_id uuid,
  p_title text,
  p_content text,
  p_scheduled_for timestamptz,
  p_request_id uuid,
  p_request_fingerprint text
)
RETURNS TABLE (
  scheduled_post_id uuid,
  scheduled_for timestamptz,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $fn$
DECLARE
  v_existing public.community_scheduled_posts%ROWTYPE;
  v_created public.community_scheduled_posts%ROWTYPE;
BEGIN
  IF p_community_id IS NULL OR p_actor_id IS NULL OR p_request_id IS NULL
     OR length(btrim(coalesce(p_content, ''))) NOT BETWEEN 1 AND 10000
     OR p_scheduled_for IS NULL OR p_scheduled_for <= now() OR p_scheduled_for > now() + interval '1 year'
     OR p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid scheduled Circle post' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_content_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle content features are disabled' USING ERRCODE = '42501';
  END IF;
  IF NOT public.can_manage_community_members_v1(p_community_id, p_actor_id, 'content_moderation') THEN
    RAISE EXCEPTION 'Moderation capability required to schedule posts' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing FROM public.community_scheduled_posts
  WHERE community_id = p_community_id AND author_id = p_actor_id AND request_id = p_request_id
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing.request_fingerprint <> p_request_fingerprint THEN
      RAISE EXCEPTION 'Scheduled post idempotency conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_existing.scheduled_for, v_existing.status;
    RETURN;
  END IF;

  INSERT INTO public.community_scheduled_posts (
    community_id, author_id, title, content, scheduled_for, request_id, request_fingerprint
  )
  VALUES (
    p_community_id, p_actor_id, NULLIF(btrim(coalesce(p_title, '')), ''), btrim(p_content),
    p_scheduled_for, p_request_id, p_request_fingerprint
  )
  RETURNING * INTO v_created;

  RETURN QUERY SELECT v_created.id, v_created.scheduled_for, v_created.status;
END;
$fn$;

REVOKE ALL ON FUNCTION public.schedule_community_post_v1(text, uuid, text, text, timestamptz, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_community_post_v1(text, uuid, text, text, timestamptz, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_due_scheduled_community_posts_v1(
  p_lease_owner text,
  p_lease_seconds integer DEFAULT 60,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  scheduled_post_id uuid,
  community_id text,
  author_id uuid,
  title text,
  content text,
  scheduled_for timestamptz,
  attempt_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF length(btrim(coalesce(p_lease_owner, ''))) NOT BETWEEN 1 AND 120
     OR p_lease_seconds NOT BETWEEN 10 AND 600 THEN
    RAISE EXCEPTION 'Invalid scheduler lease parameters' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_communities_v1' AND enabled = true)
     OR NOT EXISTS (SELECT 1 FROM public.server_feature_flags WHERE name = 'shared_community_content_v1' AND enabled = true) THEN
    RAISE EXCEPTION 'Circle content features are disabled' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT sp.id
    FROM public.community_scheduled_posts AS sp
    WHERE (sp.status = 'scheduled' AND sp.scheduled_for <= now())
       OR (sp.status = 'claimed' AND sp.lease_expires_at < now())
    ORDER BY sp.scheduled_for ASC
    LIMIT LEAST(GREATEST(coalesce(p_limit, 20), 1), 50)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.community_scheduled_posts AS p
  SET status = 'claimed',
      lease_owner = p_lease_owner,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      attempt_count = p.attempt_count + 1,
      updated_at = now()
  FROM due
  WHERE p.id = due.id
  RETURNING p.id, p.community_id, p.author_id, p.title, p.content, p.scheduled_for, p.attempt_count;
END;
$fn$;

REVOKE ALL ON FUNCTION public.claim_due_scheduled_community_posts_v1(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_scheduled_community_posts_v1(text, integer, integer) TO service_role;
