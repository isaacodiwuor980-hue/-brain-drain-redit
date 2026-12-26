import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assertIsolatedTarget,
  PROTECTED_PRIMARY_PROJECT_REF,
  verifyIsolatedRestoreCatalog,
  verifyRestoredStorageObjects,
} from "./verify-supabase-restore.mjs";

async function makeHealthyRestoredDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;

    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    INSERT INTO auth.users(id, email) VALUES (gen_random_uuid(), 'restored@example.test');

    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false);
    INSERT INTO storage.buckets(id, name, public) VALUES
      ('profile-media', 'profile-media', true),
      ('stories-media', 'stories-media', false);

    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text);
    INSERT INTO supabase_migrations.schema_migrations(version, name) VALUES ('0001', 'init');

    CREATE SCHEMA private;
    REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

    CREATE TABLE public.server_feature_flags (name text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false);
    INSERT INTO public.server_feature_flags(name, enabled) VALUES ('shared_posts_v1', false);

    ALTER TABLE public.server_feature_flags ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.server_feature_flags FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.server_feature_flags TO service_role;
  `);
  return db;
}

describe("isolated Supabase restore verification (W6)", () => {
  it("unconditionally refuses Primary project refs", () => {
    expect(() =>
      assertIsolatedTarget(`https://${PROTECTED_PRIMARY_PROJECT_REF}.supabase.co`),
    ).toThrow(PROTECTED_PRIMARY_PROJECT_REF);
    expect(() => assertIsolatedTarget("https://isolated-restore.supabase.co")).not.toThrow();
  });

  it("passes healthy restored catalogs and rejects leaked grants, missing RLS, public stories-media, or enabled flags", async () => {
    const db = await makeHealthyRestoredDb();
    try {
      const ok = await verifyIsolatedRestoreCatalog((sql, params) => db.query(sql, params), {
        minUsers: 1,
        minMigrations: 1,
      });
      expect(ok.userCount).toBe(1);
      expect(ok.buckets).toEqual([
        { id: "profile-media", public: true },
        { id: "stories-media", public: false },
      ]);

      await db.exec("GRANT SELECT ON TABLE public.server_feature_flags TO authenticated");
      await expect(
        verifyIsolatedRestoreCatalog((sql, params) => db.query(sql, params)),
      ).rejects.toThrow(/Residual public table grants/i);

      await db.exec("REVOKE ALL ON TABLE public.server_feature_flags FROM authenticated");
      await db.exec(
        "UPDATE public.server_feature_flags SET enabled = true WHERE name = 'shared_posts_v1'",
      );
      await expect(
        verifyIsolatedRestoreCatalog((sql, params) => db.query(sql, params)),
      ).rejects.toThrow(/server_feature_flags enabled/i);

      await db.exec("UPDATE public.server_feature_flags SET enabled = false");
      await db.exec("UPDATE storage.buckets SET public = true WHERE id = 'stories-media'");
      await expect(
        verifyIsolatedRestoreCatalog((sql, params) => db.query(sql, params)),
      ).rejects.toThrow(/stories-media MUST NOT be public/i);

      await db.exec("UPDATE storage.buckets SET public = false WHERE id = 'stories-media'");
      await db.exec("GRANT SELECT (name) ON TABLE public.server_feature_flags TO authenticated");
      await expect(
        verifyIsolatedRestoreCatalog((sql, params) => db.query(sql, params)),
      ).rejects.toThrow(/Residual public column grants/i);
      await db.exec("REVOKE ALL ON TABLE public.server_feature_flags FROM authenticated");

      await db.exec(`
        CREATE FUNCTION private.can_self_join_public_community_v1(p_community_id text, p_user_id uuid)
        RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
        REVOKE ALL ON FUNCTION private.can_self_join_public_community_v1(text, uuid) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION private.can_self_join_public_community_v1(text, uuid) TO authenticated, service_role;

        CREATE FUNCTION private.is_current_user_conversation_participant(p_conversation_id text)
        RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
        REVOKE ALL ON FUNCTION private.is_current_user_conversation_participant(text) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION private.is_current_user_conversation_participant(text) TO authenticated, service_role;
      `);
      await expect(
        verifyIsolatedRestoreCatalog((sql, params) => db.query(sql, params)),
      ).resolves.toMatchObject({ ok: true });

      await db.exec(
        "GRANT EXECUTE ON FUNCTION private.can_self_join_public_community_v1(text, uuid) TO anon",
      );
      await expect(
        verifyIsolatedRestoreCatalog((sql, params) => db.query(sql, params)),
      ).rejects.toThrow(/Residual PUBLIC\/anon\/authenticated EXECUTE/i);
      await db.exec(
        "REVOKE EXECUTE ON FUNCTION private.can_self_join_public_community_v1(text, uuid) FROM anon",
      );

      await db.exec(`
        CREATE FUNCTION private.is_community_admin(p_community_id text)
        RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
        REVOKE ALL ON FUNCTION private.is_community_admin(text) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION private.is_community_admin(text) TO authenticated;
      `);
      await expect(
        verifyIsolatedRestoreCatalog((sql, params) => db.query(sql, params)),
      ).rejects.toThrow(/is_community_admin/i);
    } finally {
      await db.close();
    }
  }, 30_000);

  it("verifies restored Storage object bytes via SHA-256 and detects tampering", async () => {
    const bytes = Buffer.from("restored-story-image");
    const manifest = {
      objects: [
        {
          bucket: "stories-media",
          path: "u1/test.png",
          sizeBytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    };

    await expect(
      verifyRestoredStorageObjects(manifest, {
        fetchObject: async () => bytes,
      }),
    ).resolves.toEqual({ verifiedObjects: 1 });

    await expect(
      verifyRestoredStorageObjects(manifest, {
        fetchObject: async () => Buffer.from("corrupted-story-imge"),
      }),
    ).rejects.toThrow(/SHA-256 mismatch/i);
  });
});
