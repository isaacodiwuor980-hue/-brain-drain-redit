import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const migration = () => readFile(
  "supabase/migrations/20261213160000_revoke_app_admins_browser_grants.sql",
  "utf8",
);

describe("app_admins browser grant remediation", () => {
  it("revokes browser DML, preserves service access and leaves data unchanged", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE ROLE service_role BYPASSRLS;
        CREATE TABLE public.app_admins(id integer PRIMARY KEY);
        INSERT INTO public.app_admins VALUES (1);
        ALTER TABLE public.app_admins ENABLE ROW LEVEL SECURITY;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.app_admins TO anon, authenticated, service_role;
      `);
      await db.exec(await migration());

      const privileges = await db.query<{
        anon: boolean;
        authenticated: boolean;
        service: boolean;
      }>(`
        SELECT
          has_table_privilege('anon','public.app_admins','SELECT,INSERT,UPDATE,DELETE') AS anon,
          has_table_privilege('authenticated','public.app_admins','SELECT,INSERT,UPDATE,DELETE') AS authenticated,
          has_table_privilege('service_role','public.app_admins','SELECT,INSERT,UPDATE,DELETE') AS service
      `);
      expect(privileges.rows).toEqual([{ anon: false, authenticated: false, service: true }]);
      expect((await db.query("SELECT id FROM public.app_admins")).rows).toEqual([{ id: 1 }]);
    } finally {
      await db.close();
    }
  });

  it("is safe when the legacy table is absent", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
      await expect(db.exec(await migration())).resolves.toBeUndefined();
    } finally {
      await db.close();
    }
  });
});
