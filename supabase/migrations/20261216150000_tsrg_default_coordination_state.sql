-- Ensure the coordination-damping lookup is total for every post.
-- This is an additive schema proposal; do not apply to a live project until
-- the primary/staging migration and backup gates are approved.
--
-- Missing rows previously made the TSRG page adapter fail closed for every
-- ordinary post because the foundation migration created the table but did
-- not seed existing posts or install a posts INSERT trigger. Default rows
-- mean "no recorded damping assessment", NOT proof that a post is safe or
-- free of coordinated activity. A trusted producer is still required to
-- write non-default signals.

BEGIN;

CREATE TABLE IF NOT EXISTS public.post_flag_state (
  post_id text PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
  brigade_damping numeric(3,2) NOT NULL DEFAULT 1
    CHECK (brigade_damping BETWEEN 0 AND 1),
  brigade_until timestamptz,
  ring_damping numeric(3,2) NOT NULL DEFAULT 1
    CHECK (ring_damping BETWEEN 0 AND 1),
  ring_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.post_flag_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_flag_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.post_flag_state TO service_role;

CREATE OR REPLACE FUNCTION public.ensure_post_coordination_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  INSERT INTO public.post_flag_state (post_id)
  VALUES (NEW.id)
  ON CONFLICT (post_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.ensure_post_coordination_state() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_post_coordination_state() TO service_role;

DROP TRIGGER IF EXISTS posts_create_coordination_state ON public.posts;
CREATE TRIGGER posts_create_coordination_state
AFTER INSERT ON public.posts
FOR EACH ROW
EXECUTE FUNCTION public.ensure_post_coordination_state();

-- Backfill is idempotent and does not overwrite an existing coordination
-- assessment or its expiry/damping values.
INSERT INTO public.post_flag_state (post_id)
SELECT id FROM public.posts
ON CONFLICT (post_id) DO NOTHING;

COMMIT;
