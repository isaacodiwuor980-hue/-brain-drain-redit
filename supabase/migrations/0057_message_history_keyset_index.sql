-- Supports stable keyset pagination of shared conversation history.
-- The tie-breaker keeps the boundary deterministic when multiple messages
-- share the same created_at timestamp.
CREATE INDEX IF NOT EXISTS messages_conversation_created_id_idx
  ON public.messages (conversation_id, created_at DESC, id DESC);
