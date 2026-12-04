-- Remove the obsolete secondary subject-translation mechanism.
-- Supabase Auth UUIDs now serve as the canonical identity in every active route.
-- Stage verification confirmed the mapping table has no user rows.
-- Production must separately verify the same condition and an approved backup.

DROP FUNCTION IF EXISTS public.toggle_post_reaction_atomic(text, text, text);
DROP FUNCTION IF EXISTS public.set_post_reaction_atomic(text, text, text);
DROP FUNCTION IF EXISTS public.set_tiered_post_vote(text, text, text, text);

-- The newer weighted-reaction RPC accepts the verified auth.users UUID directly.
-- Remove only after the three legacy functions have been dropped.
DROP TABLE IF EXISTS public.user_identity_map;