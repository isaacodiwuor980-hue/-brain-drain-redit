import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

let db: PGlite;
const migrationPath = "supabase/migrations/20261216150000_tsrg_default_coordination_state.sql";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;" +
    "CREATE TABLE public.posts (id text PRIMARY KEY);" +
    "INSERT INTO public.posts (id) VALUES ('existing-a'), ('existing-b');",
  );
}, 30000);

afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  await db.exec("DROP TABLE IF EXISTS public.post_flag_state CASCADE; DROP TABLE IF EXISTS public.posts CASCADE;");
  await db.exec("CREATE TABLE public.posts (id text PRIMARY KEY); INSERT INTO public.posts (id) VALUES ($existing-a$), ($existing-b$);");
});

async function applyMigration() {
  await db.exec(await readFile(migrationPath, "utf8"));
}

describe("TSRG default coordination-state migration", () => {
  it("backfills existing posts with neutral state and creates state for future posts", async () => {
    await applyMigration();

    const initial = await db.query<{
      post_id: string; brigade_damping: string; ring_damping: string;
      brigade_until: string | null; ring_until: string | null;
    }>(
      "SELECT post_id, brigade_damping::text, ring_damping::text, brigade_until, ring_until " +
      "FROM public.post_flag_state ORDER BY post_id",
    );
    expect(initial.rows).toEqual([
      { post_id: "existing-a", brigade_damping: "1.0000", ring_damping: "1.0000", brigade_until: null, ring_until: null },
      { post_id: "existing-b", brigade_damping: "1.0000", ring_damping: "1.0000", brigade_until: null, ring_until: null },
    ]);

    await db.exec("INSERT INTO public.posts (id) VALUES ('new-post')");
    const inserted = await db.query(
      "SELECT post_id, brigade_damping::text, ring_damping::text " +
      "FROM public.post_flag_state WHERE post_id='new-post'",
    );
    expect(inserted.rows).toEqual([
      { post_id: "new-post", brigade_damping: "1.0000", ring_damping: "1.0000" },
    ]);
  });

  it("is idempotent and preserves an existing coordination assessment", async () => {
    await applyMigration();
    await db.exec("UPDATE public.post_flag_state SET brigade_damping=0.35, ring_damping=0.6 WHERE post_id='existing-a'");
    await applyMigration();
    const result = await db.query(
      "SELECT brigade_damping::text, ring_damping::text FROM public.post_flag_state WHERE post_id='existing-a'",
    );
    expect(result.rows).toEqual([{ brigade_damping: "0.3500", ring_damping: "0.6000" }]);
    const count = await db.query("SELECT count(*)::int AS count FROM public.post_flag_state");
    expect(count.rows).toEqual([{ count: 2 }]);
  });

  it("keeps the table service-only with RLS enabled", async () => {
    await applyMigration();
    const state = await db.query<{ rls: boolean }>(
      "SELECT relrowsecurity AS rls FROM pg_class WHERE oid='public.post_flag_state'::regclass",
    );
    expect(state.rows).toEqual([{ rls: true }]);

    const grants = await db.query(
      "SELECT " +
      "has_table_privilege('anon','public.post_flag_state','SELECT') AS anon_read, " +
      "has_table_privilege('authenticated','public.post_flag_state','SELECT') AS authenticated_read, " +
      "has_table_privilege('service_role','public.post_flag_state','SELECT') AS service_read",
    );
    expect(grants.rows).toEqual([{ anon_read: false, authenticated_read: false, service_read: true }]);
  });
});
