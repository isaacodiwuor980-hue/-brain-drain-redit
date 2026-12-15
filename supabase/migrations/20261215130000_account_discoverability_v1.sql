-- Account discoverability is a narrow privacy control, not a general content
-- privacy mode. It controls inclusion in public people search and suggestions.
-- Explicitly public posts/Brains and existing relationships retain their own
-- audience rules; this preference must never be presented as hiding them.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Account discoverability requires public.profiles';
  END IF;
END $$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_discoverable boolean NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute
     WHERE attrelid = 'public.profiles'::regclass
       AND attname = 'is_discoverable'
       AND atttypid = 'boolean'::regtype
       AND attnotnull
       AND attnum > 0
       AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'profiles.is_discoverable must be a non-null boolean';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS profiles_discoverable_username_idx
  ON public.profiles(username)
  WHERE is_discoverable IS TRUE;

COMMENT ON COLUMN public.profiles.is_discoverable IS
  'Controls public people search and recommendation inclusion only; not content audiences or existing follower access.';

COMMIT;
