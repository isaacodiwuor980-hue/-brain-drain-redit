-- Habits are private, account-owned records until a real moderation/reviewer
-- system is implemented. Public catalogue queries see only published rows.
-- PostgreSQL CHECK constraints cannot contain subqueries, so date-array
-- validation is encapsulated in an immutable helper.
CREATE OR REPLACE FUNCTION public.is_valid_habit_completion_log(p_dates text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $
  SELECT cardinality(p_dates) <= 3660
     AND NOT EXISTS (
       SELECT 1
       FROM unnest(p_dates) AS completion_date
       WHERE completion_date !~ '^\\d{4}-\\d{2}-\\d{2}
  id text PRIMARY KEY,
  new_routine text NOT NULL CHECK (length(btrim(new_routine)) BETWEEN 1 AND 300),
  anchor_habit text NOT NULL CHECK (length(btrim(anchor_habit)) BETWEEN 1 AND 200),
  timing text NOT NULL CHECK (timing IN ('before', 'after')),
  reward text NOT NULL CHECK (length(btrim(reward)) BETWEEN 1 AND 200),
  topic text NOT NULL CHECK (topic ~ '^[A-Za-z0-9_-]{1,80}$'),
  milestone_id text,
  mission_id text,
  completion_log text[] NOT NULL DEFAULT '{}'::text[],
  target_streak integer NOT NULL DEFAULT 7 CHECK (target_streak BETWEEN 1 AND 365),
  author_name text NOT NULL CHECK (length(btrim(author_name)) BETWEEN 1 AND 80),
  author_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'private' CHECK (status IN ('private', 'in_review', 'published')),
  reviewer_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT habits_published_requires_reviewer CHECK (
    status <> 'published' OR (reviewer_id IS NOT NULL AND published_at IS NOT NULL)
  ),
  CONSTRAINT habits_completion_log_dates CHECK (
    public.is_valid_habit_completion_log(completion_log)
  )
);

CREATE INDEX IF NOT EXISTS habits_public_published_at_idx
  ON public.habits (published_at DESC, id)
  WHERE status = 'published';
CREATE INDEX IF NOT EXISTS habits_author_updated_at_idx
  ON public.habits (author_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS habits_new_routine_search_idx
  ON public.habits USING gin (to_tsvector('english', new_routine));

ALTER TABLE public.habits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.habits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.habits TO service_role;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_habits_v1', false)
ON CONFLICT (name) DO NOTHING;

-- Service-only atomic write. The client cannot choose author_id, status,
-- reviewer_id or published_at; identity and author name come from verified
-- Firebase authentication mapped to Supabase UUID space by the API.
CREATE OR REPLACE FUNCTION public.save_private_habit_v1(
  p_habit_id text,
  p_author_id uuid,
  p_new_routine text,
  p_anchor_habit text,
  p_timing text,
  p_reward text,
  p_topic text,
  p_milestone_id text,
  p_mission_id text,
  p_completion_log text[],
  p_target_streak integer,
  p_author_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  saved public.habits%ROWTYPE;
BEGIN
  IF p_habit_id IS NULL OR p_habit_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_author_id IS NULL
     OR p_new_routine IS NULL OR length(btrim(p_new_routine)) NOT BETWEEN 1 AND 300
     OR p_anchor_habit IS NULL OR length(btrim(p_anchor_habit)) NOT BETWEEN 1 AND 200
     OR p_timing IS NULL OR p_timing NOT IN ('before', 'after')
     OR p_reward IS NULL OR length(btrim(p_reward)) NOT BETWEEN 1 AND 200
     OR p_topic IS NULL OR p_topic !~ '^[A-Za-z0-9_-]{1,80}$'
     OR p_target_streak IS NULL OR p_target_streak NOT BETWEEN 1 AND 365
     OR p_author_name IS NULL OR length(btrim(p_author_name)) NOT BETWEEN 1 AND 80
     OR p_completion_log IS NULL OR cardinality(p_completion_log) > 3660
     OR EXISTS (
       SELECT 1 FROM unnest(p_completion_log) AS completion_date
       WHERE completion_date !~ '^\\d{4}-\\d{2}-\\d{2}$'
     )
     OR (p_milestone_id IS NOT NULL AND length(p_milestone_id) > 120)
     OR (p_mission_id IS NOT NULL AND length(p_mission_id) > 120)
  THEN
    RAISE EXCEPTION 'Invalid habit data' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.habits (
    id, author_id, new_routine, anchor_habit, timing, reward, topic,
    milestone_id, mission_id, completion_log, target_streak, author_name,
    status, reviewer_id, published_at, created_at, updated_at
  )
  VALUES (
    p_habit_id, p_author_id, btrim(p_new_routine), btrim(p_anchor_habit),
    p_timing, btrim(p_reward), p_topic, p_milestone_id, p_mission_id,
    p_completion_log, p_target_streak, btrim(p_author_name),
    'private', NULL, NULL, now(), now()
  )
  ON CONFLICT (id) DO UPDATE SET
    new_routine = EXCLUDED.new_routine,
    anchor_habit = EXCLUDED.anchor_habit,
    timing = EXCLUDED.timing,
    reward = EXCLUDED.reward,
    topic = EXCLUDED.topic,
    milestone_id = EXCLUDED.milestone_id,
    mission_id = EXCLUDED.mission_id,
    completion_log = EXCLUDED.completion_log,
    target_streak = EXCLUDED.target_streak,
    author_name = EXCLUDED.author_name,
    updated_at = now()
  WHERE public.habits.author_id = EXCLUDED.author_id
    AND public.habits.status = 'private'
  RETURNING * INTO saved;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Habit is not editable' USING ERRCODE = '42501';
  END IF;
  RETURN to_jsonb(saved);
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_private_habit_v1(
  p_habit_id text,
  p_author_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  deleted_count integer;
BEGIN
  IF p_habit_id IS NULL OR p_habit_id !~ '^[A-Za-z0-9_-]{1,120}$' OR p_author_id IS NULL THEN
    RAISE EXCEPTION 'Invalid habit identity' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.habits
  WHERE id = p_habit_id AND author_id = p_author_id AND status = 'private';
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.save_private_habit_v1(text,uuid,text,text,text,text,text,text,text,text[],integer,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_private_habit_v1(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_private_habit_v1(text,uuid,text,text,text,text,text,text,text[],integer,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_private_habit_v1(text,uuid) TO service_role;

     );
$;

REVOKE ALL ON FUNCTION public.is_valid_habit_completion_log(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_valid_habit_completion_log(text[]) TO service_role;

CREATE TABLE IF NOT EXISTS public.habits (
  id text PRIMARY KEY,
  new_routine text NOT NULL CHECK (length(btrim(new_routine)) BETWEEN 1 AND 300),
  anchor_habit text NOT NULL CHECK (length(btrim(anchor_habit)) BETWEEN 1 AND 200),
  timing text NOT NULL CHECK (timing IN ('before', 'after')),
  reward text NOT NULL CHECK (length(btrim(reward)) BETWEEN 1 AND 200),
  topic text NOT NULL CHECK (topic ~ '^[A-Za-z0-9_-]{1,80}$'),
  milestone_id text,
  mission_id text,
  completion_log text[] NOT NULL DEFAULT '{}'::text[],
  target_streak integer NOT NULL DEFAULT 7 CHECK (target_streak BETWEEN 1 AND 365),
  author_name text NOT NULL CHECK (length(btrim(author_name)) BETWEEN 1 AND 80),
  author_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'private' CHECK (status IN ('private', 'in_review', 'published')),
  reviewer_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT habits_published_requires_reviewer CHECK (
    status <> 'published' OR (reviewer_id IS NOT NULL AND published_at IS NOT NULL)
  ),
  CONSTRAINT habits_completion_log_dates CHECK (
    cardinality(completion_log) <= 3660
    AND NOT EXISTS (
      SELECT 1
      FROM unnest(completion_log) AS completion_date
      WHERE completion_date !~ '^\\d{4}-\\d{2}-\\d{2}$'
    )
  )
);

CREATE INDEX IF NOT EXISTS habits_public_published_at_idx
  ON public.habits (published_at DESC, id)
  WHERE status = 'published';
CREATE INDEX IF NOT EXISTS habits_author_updated_at_idx
  ON public.habits (author_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS habits_new_routine_search_idx
  ON public.habits USING gin (to_tsvector('english', new_routine));

ALTER TABLE public.habits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.habits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.habits TO service_role;

INSERT INTO public.server_feature_flags(name, enabled)
VALUES ('shared_habits_v1', false)
ON CONFLICT (name) DO NOTHING;

-- Service-only atomic write. The client cannot choose author_id, status,
-- reviewer_id or published_at; identity and author name come from verified
-- Firebase authentication mapped to Supabase UUID space by the API.
CREATE OR REPLACE FUNCTION public.save_private_habit_v1(
  p_habit_id text,
  p_author_id uuid,
  p_new_routine text,
  p_anchor_habit text,
  p_timing text,
  p_reward text,
  p_topic text,
  p_milestone_id text,
  p_mission_id text,
  p_completion_log text[],
  p_target_streak integer,
  p_author_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  saved public.habits%ROWTYPE;
BEGIN
  IF p_habit_id IS NULL OR p_habit_id !~ '^[A-Za-z0-9_-]{1,120}$'
     OR p_author_id IS NULL
     OR p_new_routine IS NULL OR length(btrim(p_new_routine)) NOT BETWEEN 1 AND 300
     OR p_anchor_habit IS NULL OR length(btrim(p_anchor_habit)) NOT BETWEEN 1 AND 200
     OR p_timing NOT IN ('before', 'after')
     OR p_reward IS NULL OR length(btrim(p_reward)) NOT BETWEEN 1 AND 200
     OR p_topic IS NULL OR p_topic !~ '^[A-Za-z0-9_-]{1,80}$'
     OR p_target_streak IS NULL OR p_target_streak NOT BETWEEN 1 AND 365
     OR p_author_name IS NULL OR length(btrim(p_author_name)) NOT BETWEEN 1 AND 80
     OR p_completion_log IS NULL OR cardinality(p_completion_log) > 3660
     OR EXISTS (
       SELECT 1 FROM unnest(p_completion_log) AS completion_date
       WHERE completion_date !~ '^\\d{4}-\\d{2}-\\d{2}$'
     )
     OR (p_milestone_id IS NOT NULL AND length(p_milestone_id) > 120)
     OR (p_mission_id IS NOT NULL AND length(p_mission_id) > 120)
  THEN
    RAISE EXCEPTION 'Invalid habit data' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.habits (
    id, author_id, new_routine, anchor_habit, timing, reward, topic,
    milestone_id, mission_id, completion_log, target_streak, author_name,
    status, reviewer_id, published_at, created_at, updated_at
  )
  VALUES (
    p_habit_id, p_author_id, btrim(p_new_routine), btrim(p_anchor_habit),
    p_timing, btrim(p_reward), p_topic, p_milestone_id, p_mission_id,
    p_completion_log, p_target_streak, btrim(p_author_name),
    'private', NULL, NULL, now(), now()
  )
  ON CONFLICT (id) DO UPDATE SET
    new_routine = EXCLUDED.new_routine,
    anchor_habit = EXCLUDED.anchor_habit,
    timing = EXCLUDED.timing,
    reward = EXCLUDED.reward,
    topic = EXCLUDED.topic,
    milestone_id = EXCLUDED.milestone_id,
    mission_id = EXCLUDED.mission_id,
    completion_log = EXCLUDED.completion_log,
    target_streak = EXCLUDED.target_streak,
    author_name = EXCLUDED.author_name,
    updated_at = now()
  WHERE public.habits.author_id = EXCLUDED.author_id
    AND public.habits.status = 'private'
  RETURNING * INTO saved;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Habit is not editable' USING ERRCODE = '42501';
  END IF;
  RETURN to_jsonb(saved);
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_private_habit_v1(
  p_habit_id text,
  p_author_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  deleted_count integer;
BEGIN
  IF p_habit_id IS NULL OR p_habit_id !~ '^[A-Za-z0-9_-]{1,120}$' OR p_author_id IS NULL THEN
    RAISE EXCEPTION 'Invalid habit identity' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.habits
  WHERE id = p_habit_id AND author_id = p_author_id AND status = 'private';
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.save_private_habit_v1(text,uuid,text,text,text,text,text,text,text,text[],integer,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_private_habit_v1(text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_private_habit_v1(text,uuid,text,text,text,text,text,text,text[],integer,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_private_habit_v1(text,uuid) TO service_role;
