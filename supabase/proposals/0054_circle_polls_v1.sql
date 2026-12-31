-- PROPOSAL ONLY. Not applied. Apply in the owner's reviewed migration window.
-- Polls inside a Circle. Server-only access. Active members read, create and
-- vote; who voted for what is never returned, only totals after you vote.

CREATE TABLE IF NOT EXISTS public.community_polls_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  author_id uuid NOT NULL,
  question text NOT NULL CHECK (char_length(question) BETWEEN 3 AND 300),
  options text[] NOT NULL CHECK (cardinality(options) BETWEEN 2 AND 6),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_polls_v1_circle_idx
  ON public.community_polls_v1 (community_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.community_poll_votes_v1 (
  poll_id uuid NOT NULL REFERENCES public.community_polls_v1(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  option_no integer NOT NULL CHECK (option_no >= 0),
  PRIMARY KEY (poll_id, user_id)
);

ALTER TABLE public.community_polls_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_poll_votes_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_polls_v1, public.community_poll_votes_v1 FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.community_polls_v1, public.community_poll_votes_v1 TO service_role;

CREATE OR REPLACE FUNCTION public.require_circle_member_v1(p_community_id text, p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_actor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.community_members
    WHERE community_id = p_community_id AND user_id = p_actor_id AND membership_status = 'active'
  ) THEN
    RAISE EXCEPTION 'active membership required' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_circle_polls_v1(p_community_id text, p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.require_circle_member_v1(p_community_id, p_actor_id);
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', p.id,
      'question', p.question,
      'options', to_jsonb(p.options),
      'myChoice', mine.option_no,
      'totals', CASE WHEN mine.option_no IS NULL THEN NULL ELSE (
        SELECT jsonb_agg((SELECT count(*) FROM public.community_poll_votes_v1 v
                          WHERE v.poll_id = p.id AND v.option_no = o.n) ORDER BY o.n)
        FROM generate_series(0, cardinality(p.options) - 1) AS o(n)) END
    ) ORDER BY p.created_at DESC)
    FROM (SELECT * FROM public.community_polls_v1 WHERE community_id = p_community_id
          ORDER BY created_at DESC LIMIT 20) p
    LEFT JOIN public.community_poll_votes_v1 mine ON mine.poll_id = p.id AND mine.user_id = p_actor_id
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.create_circle_poll_v1(
  p_community_id text, p_actor_id uuid, p_question text, p_options text[]
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE new_id uuid;
BEGIN
  PERFORM public.require_circle_member_v1(p_community_id, p_actor_id);
  IF EXISTS (SELECT 1 FROM unnest(p_options) o WHERE char_length(btrim(o)) NOT BETWEEN 1 AND 100) THEN
    RAISE EXCEPTION 'invalid option' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.community_polls_v1 (community_id, author_id, question, options)
  VALUES (p_community_id, p_actor_id, p_question, p_options)
  RETURNING id INTO new_id;
  RETURN new_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.vote_circle_poll_v1(
  p_community_id text, p_poll_id uuid, p_actor_id uuid, p_option_no integer
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE option_count integer;
BEGIN
  PERFORM public.require_circle_member_v1(p_community_id, p_actor_id);
  SELECT cardinality(options) INTO option_count FROM public.community_polls_v1
  WHERE id = p_poll_id AND community_id = p_community_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'poll not found' USING ERRCODE = 'P0002'; END IF;
  IF p_option_no IS NULL OR p_option_no < 0 OR p_option_no >= option_count THEN
    RAISE EXCEPTION 'invalid option' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.community_poll_votes_v1 (poll_id, user_id, option_no)
  VALUES (p_poll_id, p_actor_id, p_option_no)
  ON CONFLICT (poll_id, user_id) DO UPDATE SET option_no = excluded.option_no;
END;
$$;

REVOKE ALL ON FUNCTION public.require_circle_member_v1(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_circle_polls_v1(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_circle_poll_v1(text, uuid, text, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vote_circle_poll_v1(text, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_circle_polls_v1(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_circle_poll_v1(text, uuid, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.vote_circle_poll_v1(text, uuid, uuid, integer) TO service_role;
