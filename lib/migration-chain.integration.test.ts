import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile, readdir } from "node:fs/promises";

// Local substitute for Supabase's auth schema; pgvector is absent here, so this
// exercises only the explicitly supported non-semantic path, not real Supabase.
async function freshDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY, email text UNIQUE, raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULL::uuid $fn$;`);
  // Local stand-ins for the Supabase Storage objects referenced by migration 0019.
  await db.exec(`
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets(
      id text PRIMARY KEY,
      name text NOT NULL,
      public boolean NOT NULL DEFAULT false,
      file_size_limit bigint,
      allowed_mime_types text[]
    );
    CREATE TABLE storage.objects(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id text NOT NULL,
      name text NOT NULL
    );
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION storage.foldername(path text) RETURNS text[]
      LANGUAGE sql IMMUTABLE STRICT AS $fn$ SELECT string_to_array(path, '/') $fn$;
  `);
  return db;
}
async function migrations() {
  const names = (await readdir("supabase/migrations")).filter(n => /^\d+.*\.sql$/.test(n)).sort();
  return Promise.all(names.map(async name => ({ name, sql: await readFile(`supabase/migrations/${name}`, "utf8") })));
}
describe("complete local migration chain (no vector)", () => {
  it("uses unique, increasing migration version prefixes", async () => {
    const names = (await readdir("supabase/migrations")).filter(n => /^\d+.*\.sql$/.test(n)).sort();
    const versions = names.map((name) => {
      const version = /^(\d+)_/.exec(name)?.[1];
      if (!version) throw new Error(`Migration filename has no numeric version prefix: ${name}`);
      return Number(version);
    });
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
  });
  it("applies each migration in order on a fresh database", async () => {
    const db = await freshDb();
    try {
      for (const { name, sql } of await migrations()) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed`, { cause: e }); }
      }
      expect((await db.query("SELECT to_regclass('public.tiered_post_votes') AS votes")).rows).toEqual([{ votes: "tiered_post_votes" }]);
      const ownerId = "11111111-2222-4333-8444-555555555555";
      const validObjectPath = `${ownerId}/01234567-89ab-cdef-0123-456789abcdef.png`;
      await db.query(
        "INSERT INTO public.story_media_upload_registry(owner_id, object_path) VALUES ($1, $2)",
        [ownerId, validObjectPath],
      );
      await expect(db.query(
        "INSERT INTO public.story_media_upload_registry(owner_id, object_path) VALUES ($1, $2)",
        [ownerId, `${ownerId}/01234567-89ab-cdef-0123-456789abcdef.exe`],
      )).rejects.toThrow();
    } finally { await db.close(); }
  }, 60000);
  it("re-applies the additive foundation migrations on the complete schema", async () => {
    const db = await freshDb();
    try {
      const files = await migrations();
      for (const { name, sql } of files) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed`, { cause: e }); }
      }
      // 0001 uses unconditional CREATE POLICY and does not claim replay safety.
      for (const { name, sql } of files.filter(f => /^000[5-9]|^001[01]/.test(f.name))) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Re-apply ${name} failed`, { cause: e }); }
      }
      expect((await db.query("SELECT to_regclass('public.tiered_post_votes') AS votes")).rows).toEqual([{ votes: "tiered_post_votes" }]);
    } finally { await db.close(); }
  }, 60000);
});
