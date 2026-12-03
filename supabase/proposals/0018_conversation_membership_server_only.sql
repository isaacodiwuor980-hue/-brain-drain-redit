-- LOCAL REVIEW ONLY. Do not apply to a live database until the current
-- schema, grants, migration history, backup/restore and messaging write path
-- have been verified and the exact staging operation has been authorized.
--
-- The original 0001 policy lets any authenticated user insert themselves as a
-- participant in ANY conversation whose ID they know. That is an authorization
-- bypass for private conversations. No current API route in this repository
-- owns conversation membership writes, so this proposal deliberately fails
-- closed for browser roles rather than inventing a client-side join workflow.
--
-- A future server route may add participants only after checking invitation,
-- conversation ownership/admin authority and membership limits. It must use
-- the service role only on the server and must not trust a client-selected
-- participant UUID. This proposal does not create that route.
DO $$
BEGIN
  IF to_regclass('public.conversation_participants') IS NULL THEN
    RAISE EXCEPTION 'conversation_participants table missing; proposal stopped';
  END IF;
END $$;

DROP POLICY IF EXISTS "users can insert themselves into a conversation"
  ON public.conversation_participants;

REVOKE INSERT ON TABLE public.conversation_participants
  FROM PUBLIC, anon, authenticated;
GRANT INSERT ON TABLE public.conversation_participants TO service_role;
