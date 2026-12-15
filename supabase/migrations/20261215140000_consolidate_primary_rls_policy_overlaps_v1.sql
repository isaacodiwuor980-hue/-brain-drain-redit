-- Consolidate the remaining primary-schema permissive RLS overlaps.
--
-- The older 0017 migration uses policy names from an earlier schema revision.
-- This migration targets the exact current primary policy names and is a no-op
-- on staging schemas where the same permissions have already been split.
-- Every replacement uses the same owner/admin predicates as the prior policy.
-- No table grants, policy read audiences, or data rows are changed.

BEGIN;

DO $rls_overlap_hardening$
BEGIN
  -- Brain nodes: the former ALL policy also applied to SELECT, overlapping
  -- the explicit readable-Brain policy. Keep reads separate from writes.
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='brain_nodes'
      AND policyname='authors can write their own brain nodes' AND cmd='ALL'
  ) THEN
    DROP POLICY IF EXISTS "authors can write their own brain nodes" ON public.brain_nodes;
    DROP POLICY IF EXISTS rls_v2_brain_nodes_insert_own ON public.brain_nodes;
    DROP POLICY IF EXISTS rls_v2_brain_nodes_update_own ON public.brain_nodes;
    DROP POLICY IF EXISTS rls_v2_brain_nodes_delete_own ON public.brain_nodes;

    CREATE POLICY rls_v2_brain_nodes_insert_own ON public.brain_nodes
      FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.brains b
        WHERE b.id = brain_nodes.brain_id
          AND b.author_id = (SELECT auth.uid())
      ));

    CREATE POLICY rls_v2_brain_nodes_update_own ON public.brain_nodes
      FOR UPDATE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.brains b
        WHERE b.id = brain_nodes.brain_id
          AND b.author_id = (SELECT auth.uid())
      ))
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.brains b
        WHERE b.id = brain_nodes.brain_id
          AND b.author_id = (SELECT auth.uid())
      ));

    CREATE POLICY rls_v2_brain_nodes_delete_own ON public.brain_nodes
      FOR DELETE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.brains b
        WHERE b.id = brain_nodes.brain_id
          AND b.author_id = (SELECT auth.uid())
      ));
  END IF;

  -- Community member removal: preserve the owner/admin predicate and the
  -- member's self-leave predicate in one DELETE policy.
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='community_members'
      AND policyname='community admins can remove members' AND cmd='DELETE'
  ) AND EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='community_members'
      AND policyname='users can leave communities' AND cmd='DELETE'
  ) THEN
    DROP POLICY "community admins can remove members" ON public.community_members;
    DROP POLICY "users can leave communities" ON public.community_members;
    DROP POLICY IF EXISTS rls_v2_community_members_delete_admin_or_self ON public.community_members;

    CREATE POLICY rls_v2_community_members_delete_admin_or_self
      ON public.community_members
      FOR DELETE TO authenticated
      USING (
        private.is_community_admin(community_id)
        OR (SELECT auth.uid()) = user_id
      );
  END IF;

  -- Expert profiles: retain the existing SELECT policy; split owner write
  -- access into INSERT/UPDATE/DELETE with the same user_id ownership test.
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='experts'
      AND policyname='experts owner write' AND cmd='ALL'
  ) THEN
    DROP POLICY "experts owner write" ON public.experts;
    DROP POLICY IF EXISTS rls_v2_experts_insert_own ON public.experts;
    DROP POLICY IF EXISTS rls_v2_experts_update_own ON public.experts;
    DROP POLICY IF EXISTS rls_v2_experts_delete_own ON public.experts;

    CREATE POLICY rls_v2_experts_insert_own ON public.experts
      FOR INSERT TO authenticated
      WITH CHECK (user_id = (SELECT auth.uid()));

    CREATE POLICY rls_v2_experts_update_own ON public.experts
      FOR UPDATE TO authenticated
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));

    CREATE POLICY rls_v2_experts_delete_own ON public.experts
      FOR DELETE TO authenticated
      USING (user_id = (SELECT auth.uid()));
  END IF;

  -- Milestones: keep own-row SELECT separate from the three own-mission
  -- write operations. The parent mission ownership check is unchanged.
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='milestones'
      AND policyname='users can write their own milestones' AND cmd='ALL'
  ) THEN
    DROP POLICY "users can write their own milestones" ON public.milestones;
    DROP POLICY IF EXISTS rls_v2_milestones_insert_own ON public.milestones;
    DROP POLICY IF EXISTS rls_v2_milestones_update_own ON public.milestones;
    DROP POLICY IF EXISTS rls_v2_milestones_delete_own ON public.milestones;

    CREATE POLICY rls_v2_milestones_insert_own ON public.milestones
      FOR INSERT TO public
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.missions m
        WHERE m.id = milestones.mission_id
          AND m.user_id = (SELECT auth.uid())
      ));

    CREATE POLICY rls_v2_milestones_update_own ON public.milestones
      FOR UPDATE TO public
      USING (EXISTS (
        SELECT 1 FROM public.missions m
        WHERE m.id = milestones.mission_id
          AND m.user_id = (SELECT auth.uid())
      ))
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.missions m
        WHERE m.id = milestones.mission_id
          AND m.user_id = (SELECT auth.uid())
      ));

    CREATE POLICY rls_v2_milestones_delete_own ON public.milestones
      FOR DELETE TO public
      USING (EXISTS (
        SELECT 1 FROM public.missions m
        WHERE m.id = milestones.mission_id
          AND m.user_id = (SELECT auth.uid())
      ));
  END IF;

  -- Personality tests: retain the existing own-row SELECT policy and split
  -- the broad owner-write policy without changing its user_id predicate.
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='personality_tests'
      AND policyname='personality_tests write own' AND cmd='ALL'
  ) THEN
    DROP POLICY "personality_tests write own" ON public.personality_tests;
    DROP POLICY IF EXISTS rls_v2_personality_tests_insert_own ON public.personality_tests;
    DROP POLICY IF EXISTS rls_v2_personality_tests_update_own ON public.personality_tests;
    DROP POLICY IF EXISTS rls_v2_personality_tests_delete_own ON public.personality_tests;

    CREATE POLICY rls_v2_personality_tests_insert_own ON public.personality_tests
      FOR INSERT TO authenticated
      WITH CHECK ((SELECT auth.uid()) = user_id);

    CREATE POLICY rls_v2_personality_tests_update_own ON public.personality_tests
      FOR UPDATE TO authenticated
      USING ((SELECT auth.uid()) = user_id)
      WITH CHECK ((SELECT auth.uid()) = user_id);

    CREATE POLICY rls_v2_personality_tests_delete_own ON public.personality_tests
      FOR DELETE TO authenticated
      USING ((SELECT auth.uid()) = user_id);
  END IF;
END
$rls_overlap_hardening$;

COMMIT;
