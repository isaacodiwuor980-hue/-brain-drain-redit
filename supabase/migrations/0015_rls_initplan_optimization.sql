-- Evaluate JWT-derived values once per statement rather than once per row.
-- Preserve each policy's name, roles, command, permissive mode, USING and
-- WITH CHECK expressions; only wrap stable auth/current_setting calls.
DO $$
DECLARE policy record; role_sql text; rewritten_using text; rewritten_check text; create_sql text;
BEGIN
  FOR policy IN
    SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (
        coalesce(qual, '') ~* 'auth\.[a-z_][a-z0-9_]*[[:space:]]*\('
        OR coalesce(with_check, '') ~* 'auth\.[a-z_][a-z0-9_]*[[:space:]]*\('
        OR coalesce(qual, '') ~* 'current_setting[[:space:]]*\('
        OR coalesce(with_check, '') ~* 'current_setting[[:space:]]*\('
      )
  LOOP
    SELECT string_agg(
      CASE WHEN role_name::text = 'public' THEN 'PUBLIC' ELSE quote_ident(role_name::text) END,
      ', ' ORDER BY ordinal
    )
    INTO role_sql
    FROM unnest(policy.roles) WITH ORDINALITY AS role_entry(role_name, ordinal);

    rewritten_using := policy.qual;
    rewritten_check := policy.with_check;
    IF rewritten_using IS NOT NULL THEN
      rewritten_using := regexp_replace(rewritten_using, 'auth\.([a-z_][a-z0-9_]*)[[:space:]]*\(\)', '(select auth.\1())', 'gi');
      rewritten_using := regexp_replace(rewritten_using, 'current_setting\(([^()]*)\)', '(select current_setting(\1))', 'gi');
    END IF;
    IF rewritten_check IS NOT NULL THEN
      rewritten_check := regexp_replace(rewritten_check, 'auth\.([a-z_][a-z0-9_]*)[[:space:]]*\(\)', '(select auth.\1())', 'gi');
      rewritten_check := regexp_replace(rewritten_check, 'current_setting\(([^()]*)\)', '(select current_setting(\1))', 'gi');
    END IF;

    IF rewritten_using IS DISTINCT FROM policy.qual OR rewritten_check IS DISTINCT FROM policy.with_check THEN
      EXECUTE format('DROP POLICY %I ON %I.%I', policy.policyname, policy.schemaname, policy.tablename);
      create_sql := format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s',
        policy.policyname, policy.schemaname, policy.tablename, policy.permissive, policy.cmd, role_sql);
      IF rewritten_using IS NOT NULL THEN create_sql := create_sql || format(' USING (%s)', rewritten_using); END IF;
      IF rewritten_check IS NOT NULL THEN create_sql := create_sql || format(' WITH CHECK (%s)', rewritten_check); END IF;
      EXECUTE create_sql;
    END IF;
  END LOOP;
END $$;
