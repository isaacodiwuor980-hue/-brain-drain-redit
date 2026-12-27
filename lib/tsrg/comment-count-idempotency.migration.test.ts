import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
    CREATE TABLE public.posts(
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES auth.users(id),
      comment_count integer NOT NULL DEFAULT 0
    );
    CREATE TABLE public.comments(
      id text PRIMARY KEY,
      post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
      parent_id text REFERENCES public.comments(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id),
      content text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      edited_at timestamptz,
      deleted_at timestamptz,
      is_pinned boolean NOT NULL DEFAULT false
    );
    CREATE INDEX comments_parent_idx ON public.comments(parent_id);
    CREATE INDEX idx_comments_parent_id ON public.comments(parent_id);
    INSERT INTO auth.users VALUES ('${alice}'), ('${bob}');
    INSERT INTO public.posts(id,user_id) VALUES ('post-1','${alice}');

    -- Model the pre-repair counter trigger installed by 0001.
    CREATE FUNCTION public.update_post_comment_count()
      RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
      DECLARE affected_post_id text;
      BEGIN
        IF TG_OP='DELETE' THEN affected_post_id:=OLD.post_id;
        ELSE affected_post_id:=NEW.post_id; END IF;
        UPDATE public.posts SET comment_count=(
          SELECT count(*) FROM public.comments c WHERE c.post_id=affected_post_id
        ) WHERE id=affected_post_id;
        IF TG_OP='DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END $$;
    CREATE TRIGGER comments_count_sync AFTER INSERT OR DELETE ON public.comments
      FOR EACH ROW EXECUTE FUNCTION public.update_post_comment_count();

    GRANT SELECT, INSERT, UPDATE, DELETE ON public.comments TO anon, authenticated, service_role;
    GRANT SELECT, UPDATE ON public.posts TO service_role;
  `);
  await db.exec(await readFile(
    "supabase/migrations/0025_repair_comment_count_and_idempotency.sql",
    "utf8",
  ));
}, 30000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec("DELETE FROM public.comments; UPDATE public.posts SET comment_count = 0;");
});

async function createComment(
  commentId: string,
  parentId: string | null,
  content: string,
  userId = alice,
) {
  return (await db.query<{ result: Record<string, unknown> }>(
    "SELECT public.create_post_comment_idempotent($1,$2,'post-1',$3,$4) AS result",
    [userId, commentId, parentId, content],
  )).rows[0].result;
}

async function count() {
  return (await db.query<{ comment_count: number }>(
    "SELECT comment_count FROM public.posts WHERE id='post-1'",
  )).rows[0].comment_count;
}

async function lifecycleRpc(
  fn: "delete_post_comment" | "restore_post_comment" | "edit_post_comment",
  args: unknown[],
) {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(",");
  return db.query(
    `SELECT public.${fn}(${placeholders}) AS result`,
    args,
  );
}

describe("Supabase comment counter and idempotency repair (synthetic PGlite only)", () => {
  it("removes the duplicate parent_id index while retaining the base index", async () => {
    const indexes = await db.query<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes
      WHERE schemaname='public' AND tablename='comments'
        AND indexname IN ('comments_parent_idx', 'idx_comments_parent_id')
      ORDER BY indexname
    `);
    expect(indexes.rows).toEqual([{ indexname: "comments_parent_idx" }]);
  });

  it("counts a new stable-ID comment once and replays it without duplication", async () => {
    const first = await createComment("comment-1", null, "Root comment");
    expect(first).toMatchObject({ id: "comment-1", replayed: false, isDeleted: false });
    expect(await count()).toBe(1);

    const replay = await createComment("comment-1", null, "Root comment");
    expect(replay).toMatchObject({ id: "comment-1", replayed: true });
    expect(await count()).toBe(1);
    expect(
      (await db.query("SELECT count(*)::int AS count FROM public.comments WHERE id='comment-1'")).rows,
    ).toEqual([{ count: 1 }]);
  });

  it("rejects reuse of a comment ID for another payload or owner", async () => {
    await createComment("comment-1", null, "Original");
    await expect(createComment("comment-1", null, "Different body"))
      .rejects.toMatchObject({ code: "23505" });
    await expect(createComment("comment-1", null, "Original", bob))
      .rejects.toMatchObject({ code: "23505" });
    expect(await count()).toBe(1);
  });

  it("maintains exact visible counts through replies, edits, tombstones and restores", async () => {
    await createComment("root", null, "Root");
    await createComment("reply", "root", "Reply");
    expect(await count()).toBe(2);

    await lifecycleRpc("edit_post_comment", [alice, "reply", "Edited reply"]);
    expect(await count()).toBe(2);

    await lifecycleRpc("delete_post_comment", [alice, "root"]);
    expect(await count()).toBe(1);
    const root = (await db.query<{ content: string; deleted_at: unknown }>(
      "SELECT content,deleted_at FROM public.comments WHERE id='root'",
    )).rows[0];
    expect(root.content).toBe("Root");
    expect(root.deleted_at).not.toBeNull();

    // A later INSERT used to make the old trigger count tombstones again.
    await createComment("second-root", null, "Second root");
    expect(await count()).toBe(2);

    // Restore is visible exactly once; repeated delete/restore are idempotent.
    await lifecycleRpc("restore_post_comment", [alice, "root"]);
    expect(await count()).toBe(3);
    await lifecycleRpc("restore_post_comment", [alice, "root"]);
    expect(await count()).toBe(3);
    await lifecycleRpc("delete_post_comment", [alice, "root"]);
    expect(await count()).toBe(2);
    await lifecycleRpc("delete_post_comment", [alice, "root"]);
    expect(await count()).toBe(2);
  });

  it("does not allow replying to a tombstoned parent or mutating another user's comment", async () => {
    await createComment("root", null, "Root");
    await lifecycleRpc("delete_post_comment", [alice, "root"]);
    await expect(createComment("reply-after-delete", "root", "Reply after delete")).rejects.toMatchObject({ code: "P0002" });

    await createComment("bob-comment", null, "Bob's comment", bob);
    await expect(lifecycleRpc("delete_post_comment", [alice, "bob-comment"]))
      .rejects.toMatchObject({ code: "42501" });
    await expect(lifecycleRpc("edit_post_comment", [alice, "bob-comment", "Hijack"]))
      .rejects.toMatchObject({ code: "42501" });
    expect(await count()).toBe(1);
  });

  it("recalculates when a comment changes post and keeps direct table writes unavailable", async () => {
    await db.query("INSERT INTO public.posts(id,user_id) VALUES ('post-2',$1)", [alice]);
    await createComment("movable", null, "Move source");
    await db.query("UPDATE public.comments SET post_id='post-2' WHERE id='movable'");
    expect(await count()).toBe(0);
    expect(
      (await db.query("SELECT comment_count FROM public.posts WHERE id='post-2'")).rows,
    ).toEqual([{ comment_count: 1 }]);

    const privileges = await db.query(`
      SELECT
        has_table_privilege('anon','public.comments','INSERT') AS anon_insert,
        has_table_privilege('authenticated','public.comments','INSERT') AS auth_insert,
        has_table_privilege('service_role','public.comments','INSERT') AS service_insert,
        has_table_privilege('service_role','public.comments','UPDATE') AS service_update,
        has_table_privilege('service_role','public.comments','DELETE') AS service_delete,
        has_function_privilege('authenticated','public.create_post_comment_idempotent(uuid,text,text,text,text)','EXECUTE') AS auth_rpc,
        has_function_privilege('service_role','public.create_post_comment(uuid,text,text,text)','EXECUTE') AS legacy_create_rpc,
        has_function_privilege('service_role','public.create_post_comment_idempotent(uuid,text,text,text,text)','EXECUTE') AS service_rpc
    `);
    expect(privileges.rows).toEqual([{
      anon_insert: false,
      auth_insert: false,
      service_insert: false,
      service_update: false,
      service_delete: false,
      auth_rpc: false,
      legacy_create_rpc: false,
      service_rpc: true,
    }]);

    await db.exec("SET ROLE service_role");
    try {
      await expect(
        db.query(
          "INSERT INTO public.comments(id,post_id,user_id,content) VALUES ('bad','post-1',$1,'Bad direct write')",
          [alice],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});
