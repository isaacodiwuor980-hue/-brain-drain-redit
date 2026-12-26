-- Mutual-match profile fields: Offers / Needs / Accessibility tags.
--
-- Additive only: three text[] columns defaulting to '{}' plus GIN indexes so
-- the bidirectional offers ∩ needs overlap query stays index-backed.
--
-- No column grants are added for browser roles (anon/authenticated): the
-- 0031 column allowlist is intentionally left unchanged, so these tags are
-- read and written only through the authenticated API server (service_role).
-- Matching data therefore cannot be enumerated straight from PostgREST.
--
-- Per AGENTS.md §2 this migration is source-only: applying it to any live
-- database requires the owner's reviewed migration window.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Mutual-match profile fields require public.profiles';
  END IF;
END
$preflight$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS offers_tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS needs_tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS accessibility_tags text[] NOT NULL DEFAULT '{}';

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'offers_tags'
       AND data_type = 'ARRAY'
       AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'profiles.offers_tags must be a non-null text[]';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'needs_tags'
       AND data_type = 'ARRAY'
       AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'profiles.needs_tags must be a non-null text[]';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'profiles'
       AND column_name = 'accessibility_tags'
       AND data_type = 'ARRAY'
       AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'profiles.accessibility_tags must be a non-null text[]';
  END IF;
END
$verify$;

-- Bidirectional overlap candidates are pre-filtered by these GIN indexes;
-- the deterministic score is computed in the API layer, not in SQL.
CREATE INDEX IF NOT EXISTS profiles_offers_tags_gin_idx
  ON public.profiles USING GIN (offers_tags);
CREATE INDEX IF NOT EXISTS profiles_needs_tags_gin_idx
  ON public.profiles USING GIN (needs_tags);
CREATE INDEX IF NOT EXISTS profiles_accessibility_tags_gin_idx
  ON public.profiles USING GIN (accessibility_tags);

COMMENT ON COLUMN public.profiles.offers_tags IS
  'Normalized lowercase mutual-match tags: skills/resources this user can offer. Written only by the authenticated profile API; not granted to browser roles.';
COMMENT ON COLUMN public.profiles.needs_tags IS
  'Normalized lowercase mutual-match tags: things this user is looking for. Written only by the authenticated profile API; not granted to browser roles.';
COMMENT ON COLUMN public.profiles.accessibility_tags IS
  'Normalized lowercase trust/accessibility preferences (e.g. wheelchair_accessible, daytime_only, local_meetup). Written only by the authenticated profile API; not granted to browser roles.';

COMMIT;
