import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const alice = "00000000-0000-4000-8000-00000000000a";
const bob = "00000000-0000-4000-8000-00000000000b";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      deleted_at timestamptz
    );
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      username text UNIQUE NOT NULL,
      display_name text NOT NULL
    );
    CREATE TABLE public.brains (
      id text PRIMARY KEY,
      author_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
      title text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.brain_nodes (
      id text PRIMARY KEY,
      brain_id text NOT NULL REFERENCES public.brains(id) ON DELETE CASCADE,
      node_type text NOT NULL
    );
    CREATE TABLE public.posts (
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.stories (
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.user_blocks (
      blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (blocker_id, blocked_id)
    );
    CREATE TABLE public.story_media_delete_outbox (
      object_path text PRIMARY KEY
    );
    CREATE TABLE public.server_feature_flags (
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false
    );
    INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}');
    INSERT INTO public.profiles(id, username, display_name) VALUES
      ('${alice}', 'alice', 'Alice'),
      ('${bob}', 'bob', 'Bob');
    INSERT INTO public.brains(id, author_id, title) VALUES
      ('b-alice', '${alice}', 'Alice Brain'),
      ('b-bob', '${bob}', 'Bob Brain');
    INSERT INTO public.brain_nodes(id, brain_id, node_type) VALUES
      ('n-alice', 'b-alice', 'question'),
      ('n-bob', 'b-bob', 'question');
    INSERT INTO public.posts(id, user_id, content) VALUES
      ('p-alice', '${alice}', 'Alice secret draft'),
      ('p-bob', '${bob}', 'Bob private draft');
    INSERT INTO public.stories(id, user_id, attachments) VALUES
      ('s-alice', '${alice}', '[{"path":"${alice}/photo.jpg"}]'::jsonb);
    -- Bob blocked Alice; Alice blocked Bob: Alice export must NEVER expose Bob's inbound block!
    INSERT INTO public.user_blocks(blocker_id, blocked_id) VALUES
      ('${bob}', '${alice}');
  `);
  await db.exec(await readFile("supabase/proposals/0048_account_export_and_erasure_v1.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

describe("proposal 0048: account export and erasure lifecycle", () => {
  it("exports strictly caller-owned data and never leaks inbound blocks or Bob's data", async () => {
    const res = await db.query<{ exp: Record<string, unknown> }>(
      "SELECT public.export_own_account_v1($1) AS exp",
      [alice],
    );
    const exp = res.rows[0].exp;
    expect(exp.ownerId).toBe(alice);
    expect((exp.profile as { id: string }).id).toBe(alice);
    expect((exp.brains as Array<{ id: string }>).map((b) => b.id)).toEqual(["b-alice"]);
    expect((exp.brainNodes as Array<{ id: string }>).map((n) => n.id)).toEqual(["n-alice"]);
    expect((exp.posts as Array<{ id: string }>).map((p) => p.id)).toEqual(["p-alice"]);
    expect((exp.blockedAccounts as unknown[])).toEqual([]);
  });

  it("erases caller-owned records idempotently, queues storage paths, and leaves Bob untouched", async () => {
    const reqId = "10000000-0000-4000-8000-000000000099";
    const first = await db.query<{
      res: {
        erased: boolean;
        replayed: boolean;
        requestId: string;
        storagePaths: Array<{ bucket: string; path: string }>;
        deletedCounts: Record<string, number>;
      };
    }>("SELECT public.erase_own_account_v1($1, $2) AS res", [alice, reqId]);

    expect(first.rows[0].res).toMatchObject({
      erased: true,
      replayed: false,
      requestId: reqId,
      storagePaths: [
        { bucket: "stories-media", path: `${alice}/photo.jpg` },
        { bucket: "profile-media", path: `${alice}/profile/avatar` },
        { bucket: "profile-media", path: `${alice}/profile/cover` },
      ],
      deletedCounts: {
        userBlocks: 1,
        posts: 1,
        brains: 1,
        brainNodes: 1,
        stories: 1,
        profiles: 1,
      },
    });

    // Story media queued for outbox worker too.
    const outbox = await db.query<{ object_path: string }>("SELECT object_path FROM public.story_media_delete_outbox");
    expect(outbox.rows.map((r) => r.object_path)).toEqual([`${alice}/photo.jpg`]);

    // Replay returns receipt idempotently.
    const replay = await db.query<{ res: { erased: boolean; replayed: boolean; requestId: string } }>(
      "SELECT public.erase_own_account_v1($1, $2) AS res",
      [alice, reqId],
    );
    expect(replay.rows[0].res).toMatchObject({ erased: true, replayed: true, requestId: reqId });

    // Bob's data remains untouched.
    const bobPosts = await db.query<{ id: string }>("SELECT id FROM public.posts");
    expect(bobPosts.rows.map((r) => r.id)).toEqual(["p-bob"]);
  });
});
