-- LOCAL REVIEW ONLY. Do not apply to a live database until the exact
-- deployed columns, grants, role memberships, policies, API access paths,
-- migration history and recovery state have been inspected and reconciled.
--
-- The baseline profiles table contains private fields (personal_details,
-- family, pinned_details, contact-discovery hashes and salt) while its
-- SELECT policy is public. RLS filters rows, not columns. This proposal keeps
-- public profile discovery but grants browser roles only an explicit allowlist
-- of public columns. Private profile fields remain server-only.
--
-- Any client feature that needs private fields must use a separately reviewed
-- authenticated API route with verified ownership. Do not grant those fields
-- back to authenticated clients while a public SELECT policy remains.
DO $$
DECLARE
  column_name text;
  required_columns text[] := ARRAY[
    'id', 'username', 'display_name', 'bio', 'avatar_url', 'category',
    'follower_count', 'following_count', 'created_at', 'updated_at'
  ];
  missing_columns text[];
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'profiles table missing; proposal stopped';
  END IF;

  SELECT array_agg(required.column_name)
    INTO missing_columns
    FROM unnest(required_columns) AS required(column_name)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = 'public.profiles'::regclass
        AND a.attname = required.column_name
        AND a.attnum > 0 AND NOT a.attisdropped
   );

  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'profiles public projection schema drift: %', missing_columns;
  END IF;

  -- Remove any pre-existing column-level SELECT grants on every current
  -- column, not just the sensitive names known to this repository.
  FOR column_name IN
    SELECT a.attname
      FROM pg_catalog.pg_attribute a
     WHERE a.attrelid = 'public.profiles'::regclass
       AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    EXECUTE format(
      'REVOKE SELECT (%I) ON TABLE public.profiles FROM PUBLIC, anon, authenticated',
      column_name
    );
  END LOOP;
END $$;

REVOKE SELECT ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, username, display_name, bio, avatar_url, category,
  follower_count, following_count, created_at, updated_at
) ON TABLE public.profiles TO anon, authenticated;

-- Preserve explicit trusted API access after removing browser/PUBLIC grants.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profiles TO service_role;
