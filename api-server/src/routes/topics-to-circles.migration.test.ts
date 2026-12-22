import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Replays proposal 0030 (Topics → Circles in storage, phase 1) against a
 * disposable database. It proves three things before anyone applies it:
 * the backfill only touches mapped, still-unattributed posts; every unmapped
 * topic is reported rather than dropped; and the rollback really undoes phase 1.
 */

let db: PGlite;
let proposal = "";

async function apply() {
  await db.exec(proposal);
}

beforeAll(async () => {
  proposal = await readFile("supabase/proposals/0030_topics_to_circles_storage_v1.sql", "utf8");
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;

    CREATE TABLE public.users (id uuid PRIMARY KEY);
    INSERT INTO public.users(id) VALUES ('00000000-0000-4000-8000-000000000001');

    CREATE TABLE public.topics (id text PRIMARY KEY, name text NOT NULL);
    INSERT INTO public.topics(id, name) VALUES
      ('t1', 'Engineering'), ('t2', 'Philosophy'), ('t3', 'Retired topic'), ('t4', 'Unmapped topic');

    CREATE TABLE public.communities (id text PRIMARY KEY, name text NOT NULL);
    INSERT INTO public.communities(id, name) VALUES ('circle-eng', 'Engineering'), ('circle-phil', 'Philosophy');

    CREATE TABLE public.posts (
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
      topic_id text NOT NULL REFERENCES public.topics(id),
      content text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO public.posts(id, user_id, topic_id, content) VALUES
      ('p-eng',  '00000000-0000-4000-8000-000000000001', 't1', 'engineering post'),
      ('p-phil', '00000000-0000-4000-8000-000000000001', 't2', 'philosophy post'),
      ('p-gone', '00000000-0000-4000-8000-000000000001', 't3', 'topic with no Circle'),
      ('p-none', '00000000-0000-4000-8000-000000000001', 't4', 'topic nobody mapped'),
      ('p-orph', '00000000-0000-4000-8000-000000000001', 't1', 'same topic, same Circle')
    ON CONFLICT DO NOTHING;

    -- The mapping is reviewed data. t1 → circle-eng, t2 → circle-phil,
    -- t3 → a Circle that no longer exists (must NOT be applied).
    CREATE TABLE public.seed_map (topic_id text, circle_id text);
    INSERT INTO public.seed_map VALUES ('t1', 'circle-eng'), ('t2', 'circle-phil'), ('t3', 'circle-deleted');
  `);

  // Maps are created by the reviewer, not by the migration; seed them here so the
  // proposal itself only has to do the backfill.
  await apply();
  await db.exec(`
    INSERT INTO public.topic_circle_map_v1(topic_id, circle_id) VALUES
      ('t1', 'circle-eng'), ('t2', 'circle-phil'), ('t3', 'circle-deleted');
  `);
  await apply();
}, 30_000);

afterAll(async () => {
  await db?.close();
});

describe("topics → circles storage, phase 1", () => {
  it("attributes mapped posts to their Circle and leaves the rest alone", async () => {
    const { rows } = await db.query<{ id: string; community_id: string | null }>(
      "SELECT id, community_id FROM public.posts ORDER BY id",
    );
    expect(rows).toEqual([
      { id: "p-eng", community_id: "circle-eng" },
      { id: "p-gone", community_id: null }, // mapped topic whose Circle is missing
      { id: "p-none", community_id: null }, // topic nobody mapped
      { id: "p-orph", community_id: "circle-eng" },
      { id: "p-phil", community_id: "circle-phil" },
    ]);
  });

  it("reports every unattributed topic with its post count", async () => {
    const { rows } = await db.query<{ topic_id: string; post_count: number }>(
      "SELECT topic_id, post_count FROM public.topic_circle_unmapped_v1 ORDER BY topic_id",
    );
    expect(rows).toEqual([
      { topic_id: "t3", post_count: 1 }, // mapping points at a Circle that does not exist
      { topic_id: "t4", post_count: 1 }, // no mapping at all
    ]);
  });

  it("keeps topic_id, so no read path breaks", async () => {
    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'posts'`,
    );
    expect(columns.rows.map((row) => row.column_name)).toContain("topic_id");
    const content = await db.query<{ content: string }>(
      "SELECT content FROM public.posts WHERE id = 'p-eng'",
    );
    expect(content.rows[0].content).toBe("engineering post");
  });

  it("is idempotent: re-running does not change attribution or duplicate reports", async () => {
    const before = await db.query("SELECT id, community_id FROM public.posts ORDER BY id");
    await apply();
    const after = await db.query("SELECT id, community_id FROM public.posts ORDER BY id");
    expect(after.rows).toEqual(before.rows);

    const counts = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.topic_circle_unmapped_v1",
    );
    expect(counts.rows[0].count).toBe(2);
  });

  it("never accepts a Circle that does not exist", async () => {
    await db.exec(`
      INSERT INTO public.posts(id, user_id, topic_id) VALUES ('p-bad', '00000000-0000-4000-8000-000000000001', 't3');
      UPDATE public.posts SET community_id = NULL WHERE id = 'p-bad';
    `);
    await apply();
    const row = await db.query<{ community_id: string | null }>(
      "SELECT community_id FROM public.posts WHERE id = 'p-bad'",
    );
    expect(row.rows[0].community_id).toBeNull();
  });

  it("rolls phase 1 back completely, keeping the data", async () => {
    await db.exec("SELECT public.restore_topic_storage_v1()");

    const columns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'posts'`,
    );
    const names = columns.rows.map((row) => row.column_name);
    expect(names).not.toContain("community_id");
    expect(names).toContain("topic_id");

    const tables = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name LIKE 'topic_circle_%'`,
    );
    expect(tables.rows).toHaveLength(0);

    const posts = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM public.posts");
    expect(posts.rows[0].count).toBeGreaterThan(0);
  });

  it("refuses to run the rollback after phase 2 removed topic_id", async () => {
    // Simulate phase 2 (not part of this proposal) and assert the guard fires.
    const fresh = new PGlite();
    await fresh.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.communities (id text PRIMARY KEY, name text NOT NULL DEFAULT '');
      CREATE TABLE public.posts (id text PRIMARY KEY, topic_id text, created_at timestamptz DEFAULT now());
    `);
    await fresh.exec(proposal);
    await fresh.exec("ALTER TABLE public.posts DROP COLUMN topic_id");

    await expect(fresh.exec("SELECT public.restore_topic_storage_v1()")).rejects.toThrow(
      /refusing to roll back phase 1/i,
    );
    await fresh.close();
  }, 30_000);
});
