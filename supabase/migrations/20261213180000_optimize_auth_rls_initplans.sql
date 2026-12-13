-- Wrap direct auth.uid() calls in scalar subqueries so PostgreSQL evaluates
-- the stable identity function once per statement instead of once per row.
-- This preserves policy predicates and does not change roles or table grants.
DO $migration$
DECLARE
  policy_row record;
  using_expression text;
  check_expression text;
  clauses text;
BEGIN
  FOR policy_row IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND (
        (coalesce(qual, '') LIKE '%auth.uid()%' AND coalesce(qual, '') NOT LIKE '%SELECT auth.uid()%')
        OR
        (coalesce(with_check, '') LIKE '%auth.uid()%' AND coalesce(with_check, '') NOT LIKE '%SELECT auth.uid()%')
      )
    ORDER BY tablename, policyname
  LOOP
    using_expression := CASE
      WHEN policy_row.qual IS NULL THEN NULL
      ELSE replace(policy_row.qual, 'auth.uid()', '(SELECT auth.uid())')
    END;
    check_expression := CASE
      WHEN policy_row.with_check IS NULL THEN NULL
      ELSE replace(policy_row.with_check, 'auth.uid()', '(SELECT auth.uid())')
    END;

    clauses := '';
    IF using_expression IS NOT NULL THEN
      clauses := clauses || format(' USING (%s)', using_expression);
    END IF;
    IF check_expression IS NOT NULL THEN
      clauses := clauses || format(' WITH CHECK (%s)', check_expression);
    END IF;

    EXECUTE format(
      'ALTER POLICY %I ON %I.%I%s',
      policy_row.policyname,
      policy_row.schemaname,
      policy_row.tablename,
      clauses
    );
  END LOOP;
END
$migration$;
