-- Remove overlapping permissive SELECT policies without changing who can
-- read or write. Broad ALL policies are split into INSERT/UPDATE/DELETE,
-- because separate read policies already express the intended visibility.
DROP POLICY IF EXISTS "authors can write their own brain nodes" ON public.brain_nodes;
CREATE POLICY authors_insert_own_brain_nodes ON public.brain_nodes
  FOR INSERT TO public
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.brains b
    WHERE b.id = brain_nodes.brain_id AND b.author_id = (select auth.uid())
  ));
CREATE POLICY authors_update_own_brain_nodes ON public.brain_nodes
  FOR UPDATE TO public
  USING (EXISTS (
    SELECT 1 FROM public.brains b
    WHERE b.id = brain_nodes.brain_id AND b.author_id = (select auth.uid())
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.brains b
    WHERE b.id = brain_nodes.brain_id AND b.author_id = (select auth.uid())
  ));
CREATE POLICY authors_delete_own_brain_nodes ON public.brain_nodes
  FOR DELETE TO public
  USING (EXISTS (
    SELECT 1 FROM public.brains b
    WHERE b.id = brain_nodes.brain_id AND b.author_id = (select auth.uid())
  ));

DROP POLICY IF EXISTS experts_public_read ON public.experts;
DROP POLICY IF EXISTS experts_self_read_draft ON public.experts;
CREATE POLICY experts_public_or_owner_read ON public.experts
  FOR SELECT TO public
  USING (is_public = true OR user_id = (select auth.uid()));

DROP POLICY IF EXISTS mentors_as_mentee_read ON public.mentors;
DROP POLICY IF EXISTS mentors_as_mentor_read ON public.mentors;
CREATE POLICY mentors_participant_read ON public.mentors
  FOR SELECT TO public
  USING (mentee_user_id = (select auth.uid()) OR mentor_user_id = (select auth.uid()));

DROP POLICY IF EXISTS "users can write their own milestones" ON public.milestones;
CREATE POLICY milestones_insert_own ON public.milestones
  FOR INSERT TO public
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.missions m
    WHERE m.id = milestones.mission_id AND m.user_id = (select auth.uid())
  ));
CREATE POLICY milestones_update_own ON public.milestones
  FOR UPDATE TO public
  USING (EXISTS (
    SELECT 1 FROM public.missions m
    WHERE m.id = milestones.mission_id AND m.user_id = (select auth.uid())
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.missions m
    WHERE m.id = milestones.mission_id AND m.user_id = (select auth.uid())
  ));
CREATE POLICY milestones_delete_own ON public.milestones
  FOR DELETE TO public
  USING (EXISTS (
    SELECT 1 FROM public.missions m
    WHERE m.id = milestones.mission_id AND m.user_id = (select auth.uid())
  ));

DROP POLICY IF EXISTS "users can manage their own reactions" ON public.reactions;
CREATE POLICY reactions_insert_own ON public.reactions
  FOR INSERT TO public WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY reactions_update_own ON public.reactions
  FOR UPDATE TO public
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY reactions_delete_own ON public.reactions
  FOR DELETE TO public USING ((select auth.uid()) = user_id);
