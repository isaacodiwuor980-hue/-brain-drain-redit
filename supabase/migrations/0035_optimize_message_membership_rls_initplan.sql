-- Avoid per-row re-evaluation of current-user and membership functions in
-- the message INSERT RLS policy. PostgreSQL can cache scalar subqueries as
-- init plans for the statement.
-- Applied to BRAIN-DRAIN-STAGING as migration version 20261204151522.

DROP POLICY IF EXISTS "participants can send messages as themselves"
  ON public.messages;

CREATE POLICY "participants can send messages as themselves"
  ON public.messages FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = sender_id
    AND (SELECT private.is_current_user_conversation_participant(conversation_id))
  );
