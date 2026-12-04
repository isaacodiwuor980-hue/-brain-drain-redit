import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile, readdir } from "node:fs/promises";

// Local substitute for Supabase's auth schema; pgvector is absent here, so this
// exercises only the explicitly supported non-semantic path, not real Supabase.
async function freshDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets(id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text NOT NULL);
    CREATE FUNCTION storage.foldername(path text) RETURNS text[] LANGUAGE sql IMMUTABLE AS 'SELECT string_to_array(path, ''/'')';`);
  return db;
}
async function migrations() {
  const names = (await readdir("supabase/migrations")).filter(n => /^\d+.*\.sql$/.test(n)).sort();
  return Promise.all(names.map(async name => ({ name, sql: await readFile(`supabase/migrations/${name}`, "utf8") })));
}
describe("complete local migration chain (no vector)", () => {
  it("applies each migration in order on a fresh database", async () => {
    const db = await freshDb();
    try {
      for (const { name, sql } of await migrations()) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e }); }
      }
      expect((await db.query("SELECT to_regclass('public.tiered_post_votes') AS votes, to_regclass('public.user_identity_map') AS identity_map")).rows).toEqual([{ votes: "tiered_post_votes", identity_map: "user_identity_map" }]);
      expect((await db.query("SELECT count(*)::int AS mapping_rows FROM public.user_identity_map")).rows).toEqual([{ mapping_rows: 0 }]);
      expect((await db.query("SELECT has_table_privilege('anon','public.user_identity_map','SELECT') AS anon_read, has_table_privilege('authenticated','public.user_identity_map','SELECT') AS user_read, has_table_privilege('service_role','public.user_identity_map','SELECT') AS service_read, has_table_privilege('service_role','public.user_identity_map','INSERT') AS service_insert, has_table_privilege('service_role','public.user_identity_map','UPDATE') AS service_update, has_table_privilege('service_role','public.user_identity_map','DELETE') AS service_delete, has_table_privilege('service_role','public.user_identity_map','TRUNCATE') AS service_truncate")).rows).toEqual([{ anon_read:false, user_read:false, service_read:true, service_insert:false, service_update:false, service_delete:false, service_truncate:false }]);
    } finally { await db.close(); }
  }, 60000);
  it("re-applies the additive foundation migrations on the complete schema", async () => {
    const db = await freshDb();
    try {
      const files = await migrations();
      for (const { name, sql } of files) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e }); }
      }
      // 0001 uses unconditional CREATE POLICY. Do not replay 0007: it predates 0023's read-only map grant and would restore service_role write access.
      for (const { name, sql } of files.filter(f => /^000[5689]|^001[01]/.test(f.name))) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Re-apply ${name} failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e }); }
      }
      expect((await db.query("SELECT to_regclass('public.tiered_post_votes') AS votes, to_regclass('public.user_identity_map') AS identity_map")).rows).toEqual([{ votes: "tiered_post_votes", identity_map: "user_identity_map" }]);
      expect((await db.query("SELECT count(*)::int AS mapping_rows FROM public.user_identity_map")).rows).toEqual([{ mapping_rows: 0 }]);
      expect((await db.query("SELECT has_table_privilege('anon','public.user_identity_map','SELECT') AS anon_read, has_table_privilege('authenticated','public.user_identity_map','SELECT') AS user_read, has_table_privilege('service_role','public.user_identity_map','SELECT') AS service_read, has_table_privilege('service_role','public.user_identity_map','INSERT') AS service_insert, has_table_privilege('service_role','public.user_identity_map','UPDATE') AS service_update, has_table_privilege('service_role','public.user_identity_map','DELETE') AS service_delete, has_table_privilege('service_role','public.user_identity_map','TRUNCATE') AS service_truncate")).rows).toEqual([{ anon_read:false, user_read:false, service_read:true, service_insert:false, service_update:false, service_delete:false, service_truncate:false }]);
    } finally { await db.close(); }
  }, 60000);
});
