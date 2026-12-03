-- Add the server-side ownership fields required by api-server/src/routes/skills.ts.
-- Legacy rows are preserved without inventing owners. New writes must include
-- a valid author_id; legacy null-owner rows remain quarantined from private reads.
ALTER TABLE public.skills ADD COLUMN IF NOT EXISTS author_id uuid;
ALTER TABLE public.skills ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
DECLARE existing_type text;
BEGIN
  SELECT data_type INTO existing_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'skills' AND column_name = 'author_id';
  IF existing_type IS DISTINCT FROM 'uuid' THEN
    RAISE EXCEPTION 'public.skills.author_id must be uuid; found %', existing_type;
  END IF;

  SELECT data_type INTO existing_type
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'skills' AND column_name = 'updated_at';
  IF existing_type IS DISTINCT FROM 'timestamp with time zone' THEN
    RAISE EXCEPTION 'public.skills.updated_at must be timestamptz; found %', existing_type;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.skills'::regclass AND conname = 'skills_author_id_fkey'
  ) THEN
    ALTER TABLE public.skills
      ADD CONSTRAINT skills_author_id_fkey
      FOREIGN KEY (author_id) REFERENCES auth.users(id)
      ON DELETE CASCADE NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.skills'::regclass AND conname = 'skills_author_id_required'
  ) THEN
    ALTER TABLE public.skills
      ADD CONSTRAINT skills_author_id_required
      CHECK (author_id IS NOT NULL) NOT VALID;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS skills_author_id_idx ON public.skills(author_id);
COMMENT ON COLUMN public.skills.author_id IS
  'Supabase auth user UUID. Written only by the trusted API after verified Firebase-to-Supabase identity mapping.';
COMMENT ON COLUMN public.skills.updated_at IS
  'Server-managed last update timestamp.';
