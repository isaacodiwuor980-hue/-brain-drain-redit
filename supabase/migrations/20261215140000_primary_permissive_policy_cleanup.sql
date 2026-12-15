-- Primary schema advisor cleanup.
-- Split owner-write ALL policies where a separate read policy already grants
-- the same owner rows. Drop only exact redundant read/self-leave predicates.
-- No role, owner predicate, write check, or intended read audience is widened.
-- On schema variants without these exact legacy policy shapes this migration
-- is a no-op.

BEGIN;

DO $policy_cleanup$
DECLARE
  v_owner_policy record;
  v_read_policy record;
  v_admin_policy record;
  v_self_leave_policy record;
  v_write_policy record;
  v_read_name text;
BEGIN
  -- Brain nodes: owner rows are already readable through the broader
  -- readable-brains SELECT policy. Keep owner-only INSERT/UPDATE/DELETE.
  SELECT * INTO v_owner_policy
  FROM pg_policies
  WHERE schemaname='public'
    AND tablename='brain_nodes'
    AND policyname='authors can write their own brain nodes';

  IF FOUND THEN
    SELECT * INTO v_read_policy
    FROM pg_policies
    WHERE schemaname='public'
      AND tablename='brain_nodes'
      AND policyname='brain nodes readable for readable brains'
      AND cmd='SELECT'
      AND roles=ARRAY['anon','authenticated']::name[]
      AND coalesce(qual,'') LIKE '%b.is_public%'
      AND coalesce(qual,'') LIKE '%b.author_id%'
      AND coalesce(qual,'') LIKE '%auth.uid()%';

    IF v_owner_policy.cmd='ALL'
       AND v_owner_policy.roles=ARRAY['authenticated']::name[]
       AND coalesce(v_owner_policy.qual,'') LIKE '%b.author_id%'
       AND coalesce(v_owner_policy.qual,'') LIKE '%auth.uid()%'
       AND coalesce(v_owner_policy.with_check,'')=coalesce(v_owner_policy.qual,'')
       AND FOUND THEN
      EXECUTE 'DROP POLICY "authors can write their own brain nodes" ON public.brain_nodes';
      EXECUTE $policy$
        CREATE POLICY authors_insert_own_brain_nodes
        ON public.brain_nodes FOR INSERT TO authenticated
        WITH CHECK (EXISTS (
          SELECT 1 FROM public.brains b
          WHERE b.id=brain_nodes.brain_id AND b.author_id=(SELECT auth.uid())
        ))
      $policy$;
      EXECUTE $policy$
        CREATE POLICY authors_update_own_brain_nodes
        ON public.brain_nodes FOR UPDATE TO authenticated
        USING (EXISTS (
          SELECT 1 FROM public.brains b
          WHERE b.id=brain_nodes.brain_id AND b.author_id=(SELECT auth.uid())
        ))
        WITH CHECK (EXISTS (
          SELECT 1 FROM public.brains b
          WHERE b.id=brain_nodes.brain_id AND b.author_id=(SELECT auth.uid())
        ))
      $policy$;
      EXECUTE $policy$
        CREATE POLICY authors_delete_own_brain_nodes
        ON public.brain_nodes FOR DELETE TO authenticated
        USING (EXISTS (
          SELECT 1 FROM public.brains b
          WHERE b.id=brain_nodes.brain_id AND b.author_id=(SELECT auth.uid())
        ))
      $policy$;
    END IF;
  END IF;

  -- Experts: owner reads are already included by experts_public_read; keep
  -- owner-only writes, and leave verified/public expert visibility unchanged.
  SELECT * INTO v_owner_policy
  FROM pg_policies
  WHERE schemaname='public'
    AND tablename='experts'
    AND policyname='experts owner write';
  IF FOUND THEN
    SELECT * INTO v_read_policy
    FROM pg_policies
    WHERE schemaname='public'
      AND tablename='experts'
      AND policyname='experts public read'
      AND cmd='SELECT'
      AND roles=ARRAY['authenticated']::name[]
      AND coalesce(qual,'') LIKE '%credential_status%'
      AND coalesce(qual,'') LIKE '%user_id%'
      AND coalesce(qual,'') LIKE '%auth.uid()%';

    IF v_owner_policy.cmd='ALL'
       AND v_owner_policy.roles=ARRAY['authenticated']::name[]
       AND coalesce(v_owner_policy.qual,'') LIKE '%user_id%'
       AND coalesce(v_owner_policy.qual,'') LIKE '%auth.uid()%'
       AND coalesce(v_owner_policy.with_check,'')=coalesce(v_owner_policy.qual,'')
       AND FOUND THEN
      EXECUTE 'DROP POLICY "experts owner write" ON public.experts';
      EXECUTE $policy$
        CREATE POLICY experts_owner_insert ON public.experts
        FOR INSERT TO authenticated
        WITH CHECK (user_id=(SELECT auth.uid()))
      $policy$;
      EXECUTE $policy$
        CREATE POLICY experts_owner_update ON public.experts
        FOR UPDATE TO authenticated
        USING (user_id=(SELECT auth.uid()))
        WITH CHECK (user_id=(SELECT auth.uid()))
      $policy$;
      EXECUTE $policy$
        CREATE POLICY experts_owner_delete ON public.experts
        FOR DELETE TO authenticated
        USING (user_id=(SELECT auth.uid()))
      $policy$;
    END IF;
  END IF;

  -- Circle members: the authenticated admin-delete policy already includes
  -- self-removal. Remove the PUBLIC self-only policy only when that exact
  -- self predicate is present in the authenticated policy too.
  SELECT * INTO v_admin_policy
  FROM pg_policies
  WHERE schemaname='public'
    AND tablename='community_members'
    AND policyname='community admins can remove members'
    AND cmd='DELETE'
    AND roles=ARRAY['authenticated']::name[]
    AND coalesce(qual,'') LIKE '%private.is_community_admin%'
    AND coalesce(qual,'') LIKE '%auth.uid()%'
    AND coalesce(qual,'') LIKE '%user_id%';
  SELECT * INTO v_self_leave_policy
  FROM pg_policies
  WHERE schemaname='public'
    AND tablename='community_members'
    AND policyname='users can leave communities'
    AND cmd='DELETE'
    AND roles=ARRAY['public']::name[]
    AND coalesce(qual,'') LIKE '%auth.uid()%'
    AND coalesce(qual,'') LIKE '%user_id%';
  IF FOUND AND v_admin_policy.policyname IS NOT NULL THEN
    EXECUTE 'DROP POLICY "users can leave communities" ON public.community_members';
  END IF;

  -- Milestones: retain the explicit read policy and split the duplicate
  -- owner ALL policy into three writes using exactly the same mission-owner
  -- predicate. This removes the duplicate SELECT path without broadening access.
  SELECT * INTO v_read_policy
  FROM pg_policies
  WHERE schemaname='public'
    AND tablename='milestones'
    AND policyname='users can read their own milestones'
    AND cmd='SELECT'
    AND roles=ARRAY['public']::name[];
  SELECT * INTO v_write_policy
  FROM pg_policies
  WHERE schemaname='public'
    AND tablename='milestones'
    AND policyname='users can write their own milestones'
    AND cmd='ALL'
    AND roles=ARRAY['public']::name[];
  IF v_read_policy.policyname IS NOT NULL
     AND v_write_policy.policyname IS NOT NULL
     AND v_read_policy.qual=v_write_policy.qual
     AND (v_write_policy.with_check IS NULL OR v_write_policy.with_check=v_write_policy.qual)
     AND coalesce(v_read_policy.qual,'') LIKE '%missions%'
     AND coalesce(v_read_policy.qual,'') LIKE '%auth.uid()%'
     AND coalesce(v_read_policy.qual,'') LIKE '%mission_id%' THEN
    EXECUTE 'DROP POLICY "users can write their own milestones" ON public.milestones';
    EXECUTE $policy$
      CREATE POLICY milestones_insert_own ON public.milestones
      FOR INSERT TO public
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.missions m
        WHERE m.id=milestones.mission_id AND m.user_id=(SELECT auth.uid())
      ))
    $policy$;
    EXECUTE $policy$
      CREATE POLICY milestones_update_own ON public.milestones
      FOR UPDATE TO public
      USING (EXISTS (
        SELECT 1 FROM public.missions m
        WHERE m.id=milestones.mission_id AND m.user_id=(SELECT auth.uid())
      ))
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.missions m
        WHERE m.id=milestones.mission_id AND m.user_id=(SELECT auth.uid())
      ))
    $policy$;
    EXECUTE $policy$
      CREATE POLICY milestones_delete_own ON public.milestones
      FOR DELETE TO public
      USING (EXISTS (
        SELECT 1 FROM public.missions m
        WHERE m.id=milestones.mission_id AND m.user_id=(SELECT auth.uid())
      ))
    $policy$;
  END IF;

  -- Personality tests: keep the explicit SELECT policy and replace only the
  -- duplicate ALL write policy with owner-scoped INSERT/UPDATE/DELETE.
  SELECT * INTO v_read_policy
  FROM pg_policies
  WHERE schemaname='public'
    AND tablename='personality_tests'
    AND policyname='personality_tests read own'
    AND cmd='SELECT'
    AND roles=ARRAY['authenticated']::name[];
  SELECT * INTO v_write_policy
  FROM pg_policies
  WHERE schemaname='public'
    AND tablename='personality_tests'
    AND policyname='personality_tests write own'
    AND cmd='ALL'
    AND roles=ARRAY['authenticated']::name[];
  IF v_read_policy.policyname IS NOT NULL
     AND v_write_policy.policyname IS NOT NULL
     AND v_read_policy.qual=v_write_policy.qual
     AND (v_write_policy.with_check IS NULL OR v_write_policy.with_check=v_write_policy.qual)
     AND coalesce(v_read_policy.qual,'') LIKE '%auth.uid()%'
     AND coalesce(v_read_policy.qual,'') LIKE '%user_id%' THEN
    EXECUTE 'DROP POLICY "personality_tests write own" ON public.personality_tests';
    EXECUTE $policy$
      CREATE POLICY personality_tests_insert_own ON public.personality_tests
      FOR INSERT TO authenticated
      WITH CHECK ((SELECT auth.uid())=user_id)
    $policy$;
    EXECUTE $policy$
      CREATE POLICY personality_tests_update_own ON public.personality_tests
      FOR UPDATE TO authenticated
      USING ((SELECT auth.uid())=user_id)
      WITH CHECK ((SELECT auth.uid())=user_id)
    $policy$;
    EXECUTE $policy$
      CREATE POLICY personality_tests_delete_own ON public.personality_tests
      FOR DELETE TO authenticated
      USING ((SELECT auth.uid())=user_id)
    $policy$;
  END IF;
END
$policy_cleanup$;

COMMIT;
