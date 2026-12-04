import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}');
  `);
  const migration = await readFile(
    "supabase/migrations/0023_restore_firebase_identity_map.sql",
    "utf8",
  );
  await db.exec(migration);
  await db.exec(migration);
}, 30000);

afterAll(async () => {
  await db?.close();
});

describe("restored Firebase identity-map migration (synthetic PGlite)", () => {
  it("recreates the exact mapping constraints without deriving identity from email", async () => {
    await db.query(
      "INSERT INTO public.user_identity_map(firebase_subject,supabase_uid) VALUES ($1,$2)",
      ["firebase-subject-alice", alice],
    );
    await expect(
      db.query(
        "INSERT INTO public.user_identity_map(firebase_subject,supabase_uid) VALUES ($1,$2)",
        ["firebase-subject-alice", bob],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      db.query(
        "INSERT INTO public.user_identity_map(firebase_subject,supabase_uid) VALUES ($1,$2)",
        ["firebase-subject-bob", alice],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      db.query(
        "INSERT INTO public.user_identity_map(firebase_subject,supabase_uid) VALUES ($1,$2)",
        ["invalid subject!", bob],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    expect(
      (
        await db.query(
          "SELECT firebase_subject,supabase_uid FROM public.user_identity_map",
        )
      ).rows,
    ).toEqual([{ firebase_subject: "firebase-subject-alice", supabase_uid: alice }]);
  });

  it("enables RLS and grants lookup-only access to the server role", async () => {
    const metadata = await db.query(`
      SELECT c.relrowsecurity AS rls,
        has_table_privilege('anon','public.user_identity_map','SELECT') AS anon_select,
        has_table_privilege('authenticated','public.user_identity_map','SELECT') AS auth_select,
        has_table_privilege('service_role','public.user_identity_map','SELECT') AS service_select,
        has_table_privilege('service_role','public.user_identity_map','INSERT') AS service_insert,
        has_table_privilege('service_role','public.user_identity_map','UPDATE') AS service_update,
        has_table_privilege('service_role','public.user_identity_map','DELETE') AS service_delete
      FROM pg_class c
      WHERE c.oid = 'public.user_identity_map'::regclass
    `);
    expect(metadata.rows).toEqual([{
      rls: true,
      anon_select: false,
      auth_select: false,
      service_select: true,
      service_insert: false,
      service_update: false,
      service_delete: false,
    }]);
  });

  it("lets the service resolve an existing link but cannot create or remap one", async () => {
    await db.query("DELETE FROM public.user_identity_map WHERE firebase_subject=$1", ["firebase-subject-alice"]);
    await db.query(
      "INSERT INTO public.user_identity_map(firebase_subject,supabase_uid) VALUES ($1,$2)",
      ["firebase-subject-alice", alice],
    );
    await db.exec("SET ROLE service_role");
    try {
      expect(
        (
          await db.query(
            "SELECT supabase_uid FROM public.user_identity_map WHERE firebase_subject=$1",
            ["firebase-subject-alice"],
          )
        ).rows,
      ).toEqual([{ supabase_uid: alice }]);
      await expect(
        db.query(
          "INSERT INTO public.user_identity_map(firebase_subject,supabase_uid) VALUES ($1,$2)",
          ["firebase-subject-bob", bob],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        db.query(
          "UPDATE public.user_identity_map SET supabase_uid=$1 WHERE firebase_subject=$2",
          [bob, "firebase-subject-alice"],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        db.query(
          "DELETE FROM public.user_identity_map WHERE firebase_subject=$1",
          ["firebase-subject-alice"],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  it("keeps identity provisioning absent until a trusted provisioning service exists", async () => {
    const functions = await db.query(
      "SELECT to_regprocedure('public.provision_firebase_identity(text,uuid)') AS function",
    );
    expect(functions.rows).toEqual([{ function: null }]);
  });
});
