import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";

describe("onboarding RPC-only write migration", () => {
  it("preserves service-role reads and RPC writes while denying direct table DML", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE ROLE service_role BYPASSRLS;
        CREATE SCHEMA auth;
        CREATE TABLE auth.users(id uuid PRIMARY KEY);
        CREATE TABLE public.onboarding(
          user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
          current_step text NOT NULL DEFAULT 'profile',
          profile_completed_at timestamptz,
          interests_completed_at timestamptz,
          personality_completed_at timestamptz,
          experts_completed_at timestamptz,
          completed_at timestamptz,
          scratch jsonb NOT NULL DEFAULT '{}'::jsonb,
          revision bigint NOT NULL DEFAULT 0,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        ALTER TABLE public.onboarding ENABLE ROW LEVEL SECURITY;
        INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}');
        GRANT ALL ON TABLE public.onboarding TO service_role;
        GRANT SELECT (revision) ON TABLE public.onboarding TO anon;
        GRANT UPDATE (scratch) ON TABLE public.onboarding TO authenticated;
        GRANT INSERT (user_id) ON TABLE public.onboarding TO service_role;

        CREATE FUNCTION public.start_onboarding_v1(p_user_id uuid)
        RETURNS void
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, public, auth
        AS $fn$
        BEGIN
          INSERT INTO public.onboarding(user_id,current_step,revision)
          VALUES (p_user_id,'profile',0)
          ON CONFLICT (user_id) DO NOTHING;
        END;
        $fn$;

        CREATE FUNCTION public.advance_onboarding_v2(
          p_user_id uuid,
          p_expected_revision bigint,
          p_next_step text,
          p_scratch jsonb,
          p_operation_id uuid
        )
        RETURNS void
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, public, auth
        AS $fn$
        BEGIN
          UPDATE public.onboarding
          SET current_step = p_next_step, revision = revision + 1
          WHERE user_id = p_user_id AND revision = p_expected_revision;
        END;
        $fn$;

        REVOKE ALL ON FUNCTION public.start_onboarding_v1(uuid) FROM PUBLIC, anon, authenticated;
        REVOKE ALL ON FUNCTION public.advance_onboarding_v2(uuid,bigint,text,jsonb,uuid) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.start_onboarding_v1(uuid) TO service_role;
        GRANT EXECUTE ON FUNCTION public.advance_onboarding_v2(uuid,bigint,text,jsonb,uuid) TO service_role;
      `);

      await db.exec(await readFile(
        "supabase/migrations/0064_revoke_direct_onboarding_writes.sql",
        "utf8",
      ));

      const grants = await db.query<{
        service_select: boolean;
        service_insert: boolean;
        service_update: boolean;
        service_delete: boolean;
        service_truncate: boolean;
        anon_select: boolean;
        auth_select: boolean;
        anon_column_select: boolean;
        auth_column_update: boolean;
        service_column_insert: boolean;
        service_start_execute: boolean;
        service_advance_execute: boolean;
        anon_start_execute: boolean;
        auth_advance_execute: boolean;
      }>(`
        SELECT
          has_table_privilege('service_role','public.onboarding','SELECT') AS service_select,
          has_table_privilege('service_role','public.onboarding','INSERT') AS service_insert,
          has_table_privilege('service_role','public.onboarding','UPDATE') AS service_update,
          has_table_privilege('service_role','public.onboarding','DELETE') AS service_delete,
          has_table_privilege('service_role','public.onboarding','TRUNCATE') AS service_truncate,
          has_table_privilege('anon','public.onboarding','SELECT') AS anon_select,
          has_table_privilege('authenticated','public.onboarding','SELECT') AS auth_select,
          has_column_privilege('anon','public.onboarding','revision','SELECT') AS anon_column_select,
          has_column_privilege('authenticated','public.onboarding','scratch','UPDATE') AS auth_column_update,
          has_column_privilege('service_role','public.onboarding','user_id','INSERT') AS service_column_insert,
          has_function_privilege('service_role','public.start_onboarding_v1(uuid)','EXECUTE') AS service_start_execute,
          has_function_privilege('service_role','public.advance_onboarding_v2(uuid,bigint,text,jsonb,uuid)','EXECUTE') AS service_advance_execute,
          has_function_privilege('anon','public.start_onboarding_v1(uuid)','EXECUTE') AS anon_start_execute,
          has_function_privilege('authenticated','public.advance_onboarding_v2(uuid,bigint,text,jsonb,uuid)','EXECUTE') AS auth_advance_execute
      `);
      expect(grants.rows[0]).toEqual({
        service_select: true,
        service_insert: false,
        service_update: false,
        service_delete: false,
        service_truncate: false,
        anon_select: false,
        auth_select: false,
        anon_column_select: false,
        auth_column_update: false,
        service_column_insert: false,
        service_start_execute: true,
        service_advance_execute: true,
        anon_start_execute: false,
        auth_advance_execute: false,
      });

      await db.exec("SET ROLE service_role");
      await db.query("SELECT public.start_onboarding_v1($1::uuid)", [alice]);
      await db.query(
        "SELECT public.advance_onboarding_v2($1::uuid,0,'interests','{}'::jsonb,$2::uuid)",
        [alice, "10000000-0000-4000-8000-000000000001"],
      );
      await expect(db.query(
        "INSERT INTO public.onboarding(user_id) VALUES ($1)",
        [bob],
      )).rejects.toThrow();
      await expect(db.query(
        "UPDATE public.onboarding SET current_step='done' WHERE user_id=$1",
        [alice],
      )).rejects.toThrow();
      await expect(db.query(
        "DELETE FROM public.onboarding WHERE user_id=$1",
        [alice],
      )).rejects.toThrow();
      await db.exec("RESET ROLE");

      const stored = await db.query(
        "SELECT user_id,current_step,revision FROM public.onboarding",
      );
      expect(stored.rows).toEqual([{
        user_id: alice,
        current_step: "interests",
        revision: 1,
      }]);
    } finally {
      await db.close();
    }
  });
});
