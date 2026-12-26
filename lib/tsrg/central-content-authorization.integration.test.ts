import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile, readdir } from "node:fs/promises";

const ALICE = "11111111-aaaa-4bbb-8ccc-111111111111";
const BOB = "22222222-aaaa-4bbb-8ccc-222222222222";
const CHARLIE = "33333333-aaaa-4bbb-8ccc-333333333333";
const BANNED_USER = "44444444-aaaa-4bbb-8ccc-444444444444";

const op = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: PGlite;

async function freshAuthorizedDb() {
  const instance = new PGlite({ extensions: { pgcrypto } });
  await instance.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(
      id uuid PRIMARY KEY,
      email text UNIQUE,
      raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      deleted_at timestamptz,
      banned_until timestamptz,
      is_anonymous boolean NOT NULL DEFAULT false
    );
    CREATE FUNCTION auth.jwt() RETURNS jsonb
      LANGUAGE sql STABLE AS $jwt$
        SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
      $jwt$;
    CREATE FUNCTION auth.uid() RETURNS uuid
      LANGUAGE sql STABLE AS $uid$
        SELECT nullif(auth.jwt() ->> 'sub', '')::uuid
      $uid$;
    SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);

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

  const migrationNames = (await readdir("supabase/migrations"))
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();
  for (const name of migrationNames) {
    const sql = await readFile(`supabase/migrations/${name}`, "utf8");
    await instance.exec(sql);
  }
  await instance.exec(await readFile("supabase/proposals/central_content_authorization_v1.sql", "utf8"));
  return instance;
}

async function authorizePost(postId: string, viewerId: string | null) {
  const result = await db.query<{ value: Record<string, unknown> }>(
    "SELECT public.authorize_post_access_v1($1::text, $2::uuid) AS value",
    [postId, viewerId],
  );
  return result.rows[0].value;
}

async function authorizeComment(commentId: string, viewerId: string) {
  const result = await db.query<{ value: Record<string, unknown> }>(
    "SELECT public.authorize_comment_access_v1($1::text, $2::uuid) AS value",
    [commentId, viewerId],
  );
  return result.rows[0].value;
}

async function createPost(
  id: string,
  authorId: string,
  visibility: "private" | "public" | "circle",
  communityId: string | null,
  moderationStatus: "pending" | "visible" | "hidden" | "deleted" = "visible",
) {
  await db.query(
    "INSERT INTO public.posts(id, user_id, topic_id, content, visibility, community_id) VALUES ($1, $2, 'general', $3, $4, $5)",
    [id, authorId, `Post ${id}`, visibility, communityId],
  );
  await db.query(
    "UPDATE public.post_moderation_state SET status = $2 WHERE post_id = $1",
    [id, moderationStatus],
  );
}

beforeAll(async () => {
  db = await freshAuthorizedDb();
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec(`
    SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
    CREATE OR REPLACE FUNCTION tsrg_private.binary_comment_vote_release_approved()
    RETURNS boolean
    LANGUAGE sql
    IMMUTABLE
    SET search_path = ''
    AS $fn$ SELECT true; $fn$;

    TRUNCATE public.comment_vote_operations,
             public.comment_vote_revisions,
             public.comment_votes,
             public.comment_author_position_snapshots,
             public.comments,
             public.post_moderation_state,
             public.post_creation_receipts,
             public.user_blocks,
             public.posts,
             public.community_members,
             public.communities,
             public.topics,
             auth.users CASCADE;
  `);

  await db.query("INSERT INTO public.topics(id, name, description) VALUES ('general', 'General', 'General discussion')");
  await db.query(
    "INSERT INTO auth.users(id, email, banned_until) VALUES ($1, 'alice@example.test', NULL), ($2, 'bob@example.test', NULL), ($3, 'charlie@example.test', NULL), ($4, 'banned@example.test', now() + interval '1 day')",
    [ALICE, BOB, CHARLIE, BANNED_USER],
  );
  await db.query(
    "INSERT INTO public.communities(id, name, privacy, is_active) VALUES ('circle-active', 'Active Circle', 'restricted', true), ('circle-inactive', 'Archived Circle', 'public', false)",
  );
  await db.query(
    "INSERT INTO public.community_members(community_id, user_id, role, membership_status) VALUES ('circle-active', $1, 'curator', 'active'), ('circle-active', $2, 'contributor', 'pending'), ('circle-inactive', $2, 'contributor', 'active')",
    [ALICE, BOB],
  );
});

describe("centralized content authorization SQL contract", () => {
  it("keeps browser EXECUTE privileges revoked and binary comment votes default-off before explicit test override", async () => {
    const fresh = await freshAuthorizedDb();
    try {
      const privs = await fresh.query<{
        anon_post: boolean;
        auth_post: boolean;
        srv_post: boolean;
        anon_comment: boolean;
        auth_comment: boolean;
        srv_comment: boolean;
      }>(`
        SELECT
          has_function_privilege('anon', 'public.authorize_post_access_v1(text,uuid)', 'EXECUTE') AS anon_post,
          has_function_privilege('authenticated', 'public.authorize_post_access_v1(text,uuid)', 'EXECUTE') AS auth_post,
          has_function_privilege('service_role', 'public.authorize_post_access_v1(text,uuid)', 'EXECUTE') AS srv_post,
          has_function_privilege('anon', 'public.authorize_comment_access_v1(text,uuid)', 'EXECUTE') AS anon_comment,
          has_function_privilege('authenticated', 'public.authorize_comment_access_v1(text,uuid)', 'EXECUTE') AS auth_comment,
          has_function_privilege('service_role', 'public.authorize_comment_access_v1(text,uuid)', 'EXECUTE') AS srv_comment
      `);
      expect(privs.rows[0]).toEqual({
        anon_post: false,
        auth_post: false,
        srv_post: true,
        anon_comment: false,
        auth_comment: false,
        srv_comment: true,
      });

      await expect(
        fresh.query("SELECT public.get_own_binary_comment_vote($1::uuid, 'comment-x')", [ALICE]),
      ).rejects.toThrow(/not approved for release/i);
    } finally {
      await fresh.close();
    }
  }, 30_000);

  it("enforces AUTHZ-01 private post isolation and AUTHZ-05 moderation visibility", async () => {
    await createPost("post-priv", ALICE, "private", null, "pending");
    await createPost("post-pub-pending", ALICE, "public", null, "pending");
    await createPost("post-pub-hidden", ALICE, "public", null, "hidden");
    await createPost("post-pub-visible", ALICE, "public", null, "visible");

    expect(await authorizePost("post-priv", ALICE)).toMatchObject({
      authorized: true,
      postId: "post-priv",
      authorId: ALICE,
      visibility: "private",
      communityId: null,
    });
    expect(await authorizePost("post-priv", BOB)).toEqual({ authorized: false });
    expect(await authorizePost("post-priv", null)).toEqual({ authorized: false });

    expect(await authorizePost("post-pub-pending", ALICE)).toMatchObject({ authorized: true });
    expect(await authorizePost("post-pub-pending", BOB)).toEqual({ authorized: false });
    expect(await authorizePost("post-pub-pending", null)).toEqual({ authorized: false });

    expect(await authorizePost("post-pub-hidden", ALICE)).toEqual({ authorized: false });
    expect(await authorizePost("post-pub-hidden", BOB)).toEqual({ authorized: false });

    expect(await authorizePost("post-pub-visible", null)).toMatchObject({
      authorized: true,
      visibility: "public",
    });
    expect(await authorizePost("post-pub-visible", BANNED_USER)).toEqual({ authorized: false });

    await expect(
      db.query(
        "SELECT public.create_post_comment_idempotent($1::uuid, 'c-priv', 'post-priv', NULL, 'Blocked probe')",
        [BOB],
      ),
    ).rejects.toThrow(/Post not found/i);
  });

  it("enforces AUTHZ-03 Circle active membership and immediate revocation on leave/inactive Circle", async () => {
    await createPost("post-circle", ALICE, "circle", "circle-active", "visible");
    await createPost("post-circle-archived", ALICE, "circle", "circle-inactive", "visible");

    expect(await authorizePost("post-circle", ALICE)).toMatchObject({
      authorized: true,
      visibility: "circle",
      communityId: "circle-active",
    });
    expect(await authorizePost("post-circle", BOB)).toEqual({ authorized: false });
    expect(await authorizePost("post-circle", CHARLIE)).toEqual({ authorized: false });
    expect(await authorizePost("post-circle", null)).toEqual({ authorized: false });
    expect(await authorizePost("post-circle-archived", BOB)).toEqual({ authorized: false });
    expect(await authorizePost("post-circle-archived", ALICE)).toMatchObject({ authorized: true });

    // Promote Bob to active -> authorized; then remove Bob -> immediately revoked.
    await db.query(
      "UPDATE public.community_members SET membership_status = 'active' WHERE community_id = 'circle-active' AND user_id = $1",
      [BOB],
    );
    expect(await authorizePost("post-circle", BOB)).toMatchObject({ authorized: true });
    await db.query(
      "SELECT public.create_post_comment_idempotent($1::uuid, 'c-bob-circle', 'post-circle', NULL, 'Circle reply')",
      [BOB],
    );
    expect(await authorizeComment("c-bob-circle", BOB)).toMatchObject({ authorized: true });

    await db.query(
      "DELETE FROM public.community_members WHERE community_id = 'circle-active' AND user_id = $1",
      [BOB],
    );
    expect(await authorizePost("post-circle", BOB)).toEqual({ authorized: false });
    expect(await authorizeComment("c-bob-circle", BOB)).toEqual({ authorized: false });
    await expect(
      db.query("SELECT public.edit_post_comment($1::uuid, 'c-bob-circle', 'Edited after leave')", [BOB]),
    ).rejects.toThrow(/Comment not found/i);

    // Owner erasure via delete_post_comment remains intact after Circle removal.
    const erased = await db.query<{ value: Record<string, unknown> }>(
      "SELECT public.delete_post_comment($1::uuid, 'c-bob-circle') AS value",
      [BOB],
    );
    expect(erased.rows[0].value).toMatchObject({ id: "c-bob-circle", isDeleted: true, content: "[deleted]" });
  });

  it("enforces AUTHZ-04 bilateral blocks across posts, replies, pins, and binary comment votes", async () => {
    await createPost("post-public", ALICE, "public", null, "visible");

    await db.query(
      "SELECT public.create_post_comment_idempotent($1::uuid, 'c-alice', 'post-public', NULL, 'Alice root')",
      [ALICE],
    );
    await db.query(
      "SELECT public.create_post_comment_idempotent($1::uuid, 'c-charlie', 'post-public', NULL, 'Charlie root')",
      [CHARLIE],
    );

    // Bob votes on Charlie's comment before any block exists.
    const voteBeforeBlock = await db.query<{ value: Record<string, unknown> }>(
      "SELECT public.set_binary_comment_vote($1::uuid, 'c-charlie', 'upvote', 0, $2::uuid) AS value",
      [BOB, op(1)],
    );
    expect(voteBeforeBlock.rows[0].value).toMatchObject({ revision: 1, direction: "upvote", replayed: false });

    // Charlie blocks Bob -> Bob cannot view, reply to, or vote/replay on Charlie's comment even on Alice's public post.
    await db.query("INSERT INTO public.user_blocks(blocker_id, blocked_id) VALUES ($1, $2)", [CHARLIE, BOB]);
    expect(await authorizePost("post-public", BOB)).toMatchObject({ authorized: true });
    expect(await authorizeComment("c-charlie", BOB)).toEqual({ authorized: false });
    await expect(
      db.query(
        "SELECT public.create_post_comment_idempotent($1::uuid, 'c-bob-reply-blocked', 'post-public', 'c-charlie', 'Reply')",
        [BOB],
      ),
    ).rejects.toThrow(/Parent comment not found/i);
    await expect(
      db.query("SELECT public.get_own_binary_comment_vote($1::uuid, 'c-charlie')", [BOB]),
    ).rejects.toThrow(/Comment vote target unavailable/i);
    await expect(
      db.query("SELECT public.set_binary_comment_vote($1::uuid, 'c-charlie', 'upvote', 0, $2::uuid)", [BOB, op(1)]),
    ).rejects.toThrow(/Comment vote target unavailable/i);

    // Bob blocks Alice -> Alice's post and comments become hidden from Bob, and Alice cannot pin Bob's reply.
    await db.query(
      "SELECT public.create_post_comment_idempotent($1::uuid, 'c-bob-reply-alice', 'post-public', 'c-alice', 'Bob reply')",
      [BOB],
    );
    await db.query("INSERT INTO public.user_blocks(blocker_id, blocked_id) VALUES ($1, $2)", [BOB, ALICE]);
    expect(await authorizePost("post-public", BOB)).toEqual({ authorized: false });
    expect(await authorizeComment("c-alice", BOB)).toEqual({ authorized: false });
    expect(await authorizeComment("c-bob-reply-alice", ALICE)).toEqual({ authorized: false });
    await expect(
      db.query("SELECT public.toggle_post_comment_pin($1::uuid, 'c-bob-reply-alice')", [ALICE]),
    ).rejects.toThrow(/Reply not found/i);
  });

  it("preserves AUTHZ-07 binary comment vote self-vote rejection, CAS conflicts, and idempotent replays when authorized", async () => {
    await createPost("post-open", ALICE, "public", null, "visible");
    await db.query(
      "SELECT public.create_post_comment_idempotent($1::uuid, 'c-open', 'post-open', NULL, 'Open comment')",
      [ALICE],
    );

    await expect(
      db.query("SELECT public.set_binary_comment_vote($1::uuid, 'c-open', 'upvote', 0, $2::uuid)", [ALICE, op(10)]),
    ).rejects.toThrow(/Self-voting/i);

    const first = await db.query<{ value: Record<string, unknown> }>(
      "SELECT public.set_binary_comment_vote($1::uuid, 'c-open', 'downvote', 0, $2::uuid) AS value",
      [BOB, op(11)],
    );
    expect(first.rows[0].value).toEqual({
      commentId: "c-open",
      revision: 1,
      direction: "downvote",
      replayed: false,
    });

    const replay = await db.query<{ value: Record<string, unknown> }>(
      "SELECT public.set_binary_comment_vote($1::uuid, 'c-open', 'downvote', 0, $2::uuid) AS value",
      [BOB, op(11)],
    );
    expect(replay.rows[0].value).toEqual({
      commentId: "c-open",
      revision: 1,
      direction: "downvote",
      replayed: true,
    });

    await expect(
      db.query("SELECT public.set_binary_comment_vote($1::uuid, 'c-open', NULL, 0, $2::uuid)", [BOB, op(12)]),
    ).rejects.toThrow(/revision conflict/i);
  });
});
