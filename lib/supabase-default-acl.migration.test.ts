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

    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
      GRANT ALL PRIVILEGES ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
      GRANT ALL PRIVILEGES ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public
      GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  `);
  await db.exec(
    await readFile("supabase/proposals/0033_supabase_admin_default_acl_hardening.sql", "utf8"),
  );
}, 30000);

afterAll(async () => {
  await db?.close();
});

describe("supabase_admin default ACL hardening proposal (PGlite only)", () => {
  it("removes browser-role defaults for future tables, sequences and functions", async () => {
    await db.exec(`
      SET ROLE supabase_admin;
      CREATE TABLE public.acl_probe (id bigserial PRIMARY KEY);
      CREATE FUNCTION public.acl_probe_fn() RETURNS integer
        LANGUAGE sql AS $$ SELECT 1 $$;
      RESET ROLE;
    `);

    const result = await db.query(`
      SELECT
        has_table_privilege('anon', 'public.acl_probe', 'SELECT') AS anon_table,
        has_table_privilege('authenticated', 'public.acl_probe', 'SELECT') AS authenticated_table,
        has_table_privilege('service_role', 'public.acl_probe', 'SELECT') AS service_table,
        has_sequence_privilege('anon', 'public.acl_probe_id_seq', 'USAGE') AS anon_sequence,
        has_sequence_privilege('authenticated', 'public.acl_probe_id_seq', 'USAGE') AS authenticated_sequence,
        has_sequence_privilege('service_role', 'public.acl_probe_id_seq', 'USAGE') AS service_sequence,
        has_function_privilege('anon', 'public.acl_probe_fn()', 'EXECUTE') AS anon_function,
        has_function_privilege('authenticated', 'public.acl_probe_fn()', 'EXECUTE') AS authenticated_function,
        has_function_privilege('service_role', 'public.acl_probe_fn()', 'EXECUTE') AS service_function
    `);
    expect(result.rows).toEqual([{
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
    await expect(db.exec(sql)).resolves.toBeDefined();

    const isolated = new PGlite();
    try {
      await isolated.exec("CREATE ROLE anon; CREATE ROLE authenticated;");
      await expect(isolated.exec(sql)).rejects.toThrow(/role supabase_admin does not exist/);
    } finally {
      await isolated.close();
    }
  });
});
