-- PROPOSAL ONLY — do not apply.
--
-- Server-side per-field profile audience.
--
-- Today the client stores `profile.visibility` locally and honours it on this
-- app's own surfaces. There is no public profile API, so the setting is
-- unenforced anywhere else — that is the gap this proposal closes.
--
-- Scope, stated honestly: MindSpool has no friends/followers graph with an
-- authoritative membership list, so the only audiences that can be enforced
-- truthfully are `public` and `only_me`. A `friends` audience is deliberately
-- not offered here; it would need a graph first (see item G).
--
-- Rules encoded here:
--   * unset means `public` (matches the client's current behaviour);
--   * `only_me` fields are omitted from the payload entirely for other viewers,
--     not blanked out, so a reader cannot tell whether the field is empty or
--     hidden;
--   * an owner always reads their own fields, whatever the setting;
--   * the reader is the verified Auth uid — a caller cannot name a viewer.
--
-- Acceptance tests:
--   api-server/src/routes/profile-fields.http.test.ts
--   api-server/src/routes/profile-fields.migration.test.ts

BEGIN;

CREATE TABLE IF NOT EXISTS public.profile_field_visibility_v1 (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  field text NOT NULL CHECK (field IN (
    'location', 'birthday', 'gender', 'phone', 'relationship',
    'work', 'education', 'hobbies', 'interests', 'places'
  )),
  audience text NOT NULL CHECK (audience IN ('public', 'only_me')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, field)
);

ALTER TABLE public.profile_field_visibility_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profile_field_visibility_v1
  FROM PUBLIC, anon, authenticated, service_role;

-- ── Write one field ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_profile_field_visibility_v1(
  p_owner uuid,
  p_field text,
  p_audience text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $set$
DECLARE
  v_row public.profile_field_visibility_v1%ROWTYPE;
BEGIN
  IF p_owner IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_owner) THEN
    RAISE EXCEPTION 'unknown owner' USING ERRCODE = '42501';
  END IF;
  IF p_audience NOT IN ('public', 'only_me') THEN
    RAISE EXCEPTION 'unknown audience' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.profile_field_visibility_v1 (owner_id, field, audience)
  VALUES (p_owner, p_field, p_audience)
  ON CONFLICT (owner_id, field) DO UPDATE
    SET audience = EXCLUDED.audience,
        updated_at = now()
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'field', v_row.field,
    'audience', v_row.audience,
    'updated_at', v_row.updated_at
  );
END;
$set$;

-- ── Read as a viewer ────────────────────────────────────────────────────────
-- Returns the visibility map the viewer is allowed to see. `p_viewer` equal to
-- `p_owner` returns everything; otherwise `only_me` rows are excluded.
CREATE OR REPLACE FUNCTION public.list_profile_field_visibility_v1(
  p_owner uuid,
  p_viewer uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $list$
DECLARE
  v_is_owner boolean := (p_viewer IS NOT NULL AND p_viewer = p_owner);
  v_rows jsonb;
BEGIN
  SELECT COALESCE(
           jsonb_object_agg(
             visible.field,
             jsonb_build_object(
               'audience', visible.audience,
               'updated_at', visible.updated_at
             )
           ),
           '{}'::jsonb
         )
    INTO v_rows
    FROM (
      SELECT field, audience, updated_at
        FROM public.profile_field_visibility_v1
       WHERE owner_id = p_owner
         AND (v_is_owner OR audience = 'public')
    ) AS visible;

  RETURN jsonb_build_object('owner_id', p_owner, 'is_owner', v_is_owner, 'fields', v_rows);
END;
$list$;

REVOKE ALL ON FUNCTION public.set_profile_field_visibility_v1(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_profile_field_visibility_v1(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
