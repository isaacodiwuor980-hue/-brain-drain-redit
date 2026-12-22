import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE ROLE supabase_admin NOLOGIN;
    GRANT supabase_admin TO postgres;
    CREATE SCHEMA graphql_public;
    CREATE SCHEMA graphql;
    GRANT ALL ON SCHEMA public, graphql_public, graphql TO supabase_admin;

    DO $$
    DECLARE target_schema text;
    BEGIN
      FOREACH target_schema IN ARRAY ARRAY['public', 'graphql_public', 'graphql'] LOOP
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA %I GRANT ALL PRIVILEGES ON TABLES TO anon, authenticated, service_role', target_schema);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA %I GRANT ALL PRIVILEGES ON SEQUENCES TO anon, authenticated, service_role', target_schema);
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA %I GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role', target_schema);
      END LOOP;
    END
    $$;
  `);
  await db.exec(
    await readFile("supabase/proposals/0033_supabase_admin_default_acl_hardening.sql", "utf8"),
  );
}, 30000);

afterAll(async () => {
  await db?.close();
});

describe("supabase_admin default ACL hardening proposal (PGlite only)", () => {
  it("removes browser-role defaults for future tables, sequences and functions in all exposed schemas", async () => {
    await db.exec(`
      SET ROLE supabase_admin;
      CREATE TABLE public.acl_probe (id bigserial PRIMARY KEY);
      CREATE TABLE graphql_public.acl_probe (id bigserial PRIMARY KEY);
      CREATE TABLE graphql.acl_probe (id bigserial PRIMARY KEY);
      CREATE FUNCTION public.acl_probe_fn() RETURNS integer
        LANGUAGE sql AS $$ SELECT 1 $$;
      CREATE FUNCTION graphql_public.acl_probe_fn() RETURNS integer
        LANGUAGE sql AS $$ SELECT 1 $$;
      CREATE FUNCTION graphql.acl_probe_fn() RETURNS integer
        LANGUAGE sql AS $$ SELECT 1 $$;
      RESET ROLE;
    `);

    const result = await db.query(`
      SELECT
        (SELECT count(*) FROM pg_default_acl d
          LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
          CROSS JOIN LATERAL aclexplode(d.defaclacl) x
          LEFT JOIN pg_roles g ON g.oid = x.grantee
          WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = 'supabase_admin')
            AND ((n.nspname IN ('public', 'graphql_public', 'graphql')
                  AND g.rolname IN ('anon', 'authenticated'))
              OR (d.defaclobjtype = 'f' AND x.grantee = 0 AND x.privilege_type = 'EXECUTE'))) AS leaked_defaults,
        has_table_privilege('anon', 'public.acl_probe', 'SELECT') AS anon_table,
        has_table_privilege('authenticated', 'graphql_public.acl_probe', 'SELECT') AS authenticated_table,
        has_table_privilege('service_role', 'graphql.acl_probe', 'SELECT') AS service_table,
        has_sequence_privilege('anon', 'public.acl_probe_id_seq', 'USAGE') AS anon_sequence,
        has_sequence_privilege('authenticated', 'graphql_public.acl_probe_id_seq', 'USAGE') AS authenticated_sequence,
        has_sequence_privilege('service_role', 'graphql.acl_probe_id_seq', 'USAGE') AS service_sequence,
        has_function_privilege('anon', 'public.acl_probe_fn()', 'EXECUTE') AS anon_function,
        has_function_privilege('authenticated', 'graphql_public.acl_probe_fn()', 'EXECUTE') AS authenticated_function,
        has_function_privilege('service_role', 'graphql.acl_probe_fn()', 'EXECUTE') AS service_function
    `);
    expect(result.rows).toEqual([{
      leaked_defaults: 0,
      anon_table: false,
      authenticated_table: false,
      service_table: true,
      anon_sequence: false,
      authenticated_sequence: false,
      service_sequence: true,
      anon_function: false,
      authenticated_function: false,
      service_function: true,
    }]);
  });

  it("is replay-safe and fails closed when the privileged owner role is missing", async () => {
    const sql = await readFile(
      "supabase/proposals/0033_supabase_admin_default_acl_hardening.sql",
      "utf8",
    );
    await db.exec(sql);

    const isolated = new PGlite();
    try {
      await isolated.exec("CREATE ROLE anon; CREATE ROLE authenticated;");
      await expect(isolated.exec(sql)).rejects.toThrow(/role supabase_admin does not exist/);
    } finally {
      await isolated.close();
    }
  });
});
