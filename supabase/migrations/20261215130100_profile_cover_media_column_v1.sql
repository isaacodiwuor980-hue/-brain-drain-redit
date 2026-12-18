-- Restore the cover image field consumed by the authenticated profile API.
-- Staging already has this column; older primary schemas do not. Nullable is
-- intentional because existing accounts may not have uploaded a cover image.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Profile cover media requires public.profiles';
  END IF;
END
$preflight$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS cover_url text;

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema='public'
       AND table_name='profiles'
       AND column_name='cover_url'
       AND data_type='text'
       AND is_nullable='YES'
  ) THEN
    RAISE EXCEPTION 'public.profiles.cover_url must be nullable text';
  END IF;
END
$verify$;

COMMENT ON COLUMN public.profiles.cover_url IS
  'Optional profile cover image URL written by the authenticated profile API after server-validated Storage upload.';

COMMIT;
