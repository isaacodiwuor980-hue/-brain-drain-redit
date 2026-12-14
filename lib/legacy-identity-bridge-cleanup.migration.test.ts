import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const migrationPath = "supabase/migrations/20261214110000_retire_legacy_identity_bridge.sql";

async function legacyIdentityDb() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA private;
    CREATE TABLE public.user_identity_map(
      legacy_subject text PRIMARY KEY,
      supabase_uid uuid NOT NULL UNIQUE REFERENCES auth.users(id),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.user_identity_map ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.user_identity_map FROM PUBLIC, anon, authenticated, service_role;
    CREATE FUNCTION public.provision_firebase_identity(p_subject text)
    RETURNS uuid LANGUAGE sql SECURITY DEFINER
    AS $$ SELECT NULL::uuid $$;
    CREATE FUNCTION private.provision_firebase_identity(p_subject text)
    RETURNS uuid LANGUAGE sql SECURITY DEFINER
    SET search_path = pg_catalog, public, auth
    AS $$ SELECT NULL::uuid $$;
    REVOKE ALL ON FUNCTION public.provision_firebase_identity(text)
      FROM PUBLIC, anon, authenticated, service_role;
    REVOKE ALL ON FUNCTION private.provision_firebase_identity(text)
      FROM PUBLIC, anon, authenticated, service_role;
  `);
  return db;
}

const migration = await readFile(migrationPath, "utf8");

describe("retired secondary identity bridge cleanup", () => {
  it("locks the table before counting rows and keeps RESTRICT semantics", () => {
    const lock = migration.indexOf("LOCK TABLE public.user_identity_map IN ACCESS EXCLUSIVE MODE");
    const count = migration.indexOf("SELECT count(*) FROM public.user_identity_map");
    const drop = migration.indexOf("DROP TABLE public.user_identity_map RESTRICT");
    expect(lock).toBeGreaterThan(-1);
    expect(count).toBeGreaterThan(lock);
    expect(drop).toBeGreaterThan(count);
    expect(migration).not.toMatch(/DROP TABLE\s+public\.user_identity_map\s+CASCADE/i);
  });

  it("removes the empty bridge and both exact provisioner signatures", async () => {
    const db = await legacyIdentityDb();
    try {
      await db.exec(migration);
      const state = await db.query(`
        SELECT
          to_regclass('public.user_identity_map') AS identity_map,
          to_regprocedure('public.provision_firebase_identity(text)') AS public_provisioner,
          to_regprocedure('private.provision_firebase_identity(text)') AS private_provisioner
      `);
      expect(state.rows).toEqual([{
        identity_map: null,
        public_provisioner: null,
        private_provisioner: null,
      }]);
    } finally {
      await db.close();
    }
  });

  it("aborts transactionally when any legacy mapping row remains", async () => {
    const db = await legacyIdentityDb();
    const uid = "11111111-1111-4111-8111-111111111111";
    try {
      await db.query("INSERT INTO auth.users(id) VALUES ($1)", [uid]);
      await db.query(
        "INSERT INTO public.user_identity_map(legacy_subject,supabase_uid) VALUES ($1,$2)",
        ["legacy-subject-alice", uid],
      );

      await expect(db.exec(migration)).rejects.toThrow(/contains 1 rows/i);
      await db.exec("ROLLBACK");

      expect((await db.query("SELECT legacy_subject,supabase_uid FROM public.user_identity_map")).rows)
        .toEqual([{ legacy_subject: "legacy-subject-alice", supabase_uid: uid }]);
      expect((await db.query(`
        SELECT
          to_regprocedure('public.provision_firebase_identity(text)') AS public_fn,
          to_regprocedure('private.provision_firebase_identity(text)') AS private_fn
      `)).rows[0]).toEqual({
        public_fn: "public.provision_firebase_identity(text)",
        private_fn: "private.provision_firebase_identity(text)",
      });
    } finally {
      await db.close();
    }
  });

  it("fails closed when another database object depends on the bridge table", async () => {
    const db = await legacyIdentityDb();
    try {
      await db.exec("CREATE VIEW public.legacy_identity_view AS SELECT legacy_subject FROM public.user_identity_map");
      await expect(db.exec(migration)).rejects.toThrow();
      await db.exec("ROLLBACK");

      expect((await db.query("SELECT count(*)::int AS rows FROM public.user_identity_map")).rows)
        .toEqual([{ rows: 0 }]);
      expect((await db.query(`
        SELECT to_regprocedure('private.provision_firebase_identity(text)') AS private_fn
      `)).rows).toEqual([{ private_fn: "private.provision_firebase_identity(text)" }]);
    } finally {
      await db.close();
    }
  });

  it("is idempotent when the legacy objects are already absent", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE SCHEMA private");
      await db.exec(migration);
      const state = await db.query(`
        SELECT
          to_regclass('public.user_identity_map') AS identity_map,
          to_regprocedure('private.provision_firebase_identity(text)') AS provisioner
      `);
      expect(state.rows).toEqual([{ identity_map: null, provisioner: null }]);
    } finally {
      await db.close();
    }
  });
});
