import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const postId = "post-1";
const commentId = "comment-1";

const op = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: PGlite;

async function setPostVote(
  userId: string,
  direction: "upvote" | "downvote" | null,
  tier: "mouth" | "lunch" | "house" | "life" | null,
  expectedRevision: number,
  operationId: string,
) {
  const result = await db.query<{ value: Record<string, unknown> }>(
    "SELECT public.set_weighted_reaction_two_step($1::uuid,'post',$2::text,$3::text,$4::text,$5::bigint,$6::uuid) AS value",
    [userId, postId, direction, tier, expectedRevision, operationId],
  );
  return result.rows[0].value;
}

async function createComment(
  id: string,
  content = "A useful comment",
  userId = alice,
) {
  const result = await db.query<{ value: Record<string, unknown> }>(
    "SELECT public.create_post_comment_idempotent($1::uuid,$2::text,$3::text,NULL,$4::text) AS value",
    [userId, id, postId, content],
  );
  return result.rows[0].value;
}

async function setCommentVote(
  userId: string,
  direction: "upvote" | "downvote" | null,
  expectedRevision: number,
  operationId: string,
  id = commentId,
) {
  const result = await db.query<{ value: Record<string, unknown> }>(
    "SELECT public.set_binary_comment_vote($1::uuid,$2::text,$3::text,$4::bigint,$5::uuid) AS value",
    [userId, id, direction, expectedRevision, operationId],
  );
  return result.rows[0].value;
}

async function ownCommentVote(userId: string, id = commentId) {
  const result = await db.query<{ value: Record<string, unknown> }>(
    "SELECT public.get_own_binary_comment_vote($1::uuid,$2::text) AS value",
    [userId, id],
  );
  return result.rows[0].value;
}

async function authorPosition(id = commentId) {
  const result = await db.query<{ author_position: string | null }>(
    "SELECT author_position FROM public.comment_author_position_snapshots WHERE comment_id=$1",
    [id],
  );
  return result.rows[0]?.author_position ?? null;
}

async function activeVoteCount(id = commentId) {
  const result = await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM public.comment_votes WHERE comment_id=$1",
    [id],
  );
  return result.rows[0].count;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.jwt() RETURNS jsonb
      LANGUAGE sql STABLE AS $jwt$
        SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
      $jwt$;
    CREATE FUNCTION auth.uid() RETURNS uuid
      LANGUAGE sql STABLE AS $jwt$
        SELECT nullif(auth.jwt() ->> 'sub', '')::uuid
      $jwt$;
    SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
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
    CREATE TABLE public.reactions(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_type text NOT NULL,
      target_id text NOT NULL,
      user_id uuid NOT NULL REFERENCES auth.users(id),
      reaction_type text NOT NULL CHECK (reaction_type IN ('upvote','downvote','repost')),
      tier text,
      reaction_tier_source text NOT NULL DEFAULT 'legacy_default'
        CHECK (reaction_tier_source IN ('legacy_default','explicit_choice')),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(target_type,target_id,user_id,reaction_type)
    );
    INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}');
    INSERT INTO public.posts(id,user_id) VALUES ('post-1','${alice}');
  `);
  await db.exec(await readFile("supabase/migrations/0024_versioned_two_step_weighted_reactions.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/0025_repair_comment_count_and_idempotency.sql", "utf8"));
  await db.exec(await readFile("supabase/proposals/0067_post_only_weighted_reaction_rpc.sql", "utf8"));
  await db.exec(await readFile("supabase/proposals/comment_binary_votes_v1.sql", "utf8"));
  const weightedRelease = await db.query<{ enabled: boolean }>(
    "SELECT tsrg_private.weighted_post_vote_release_approved() AS enabled",
  );
  expect(weightedRelease.rows[0]?.enabled).toBe(false);
  await db.exec(`
    CREATE OR REPLACE FUNCTION tsrg_private.weighted_post_vote_release_approved()
    RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $test$
      SELECT true;
    $test$;
  `);
  const release = await db.query<{ enabled: boolean }>(
    "SELECT tsrg_private.binary_comment_vote_release_approved() AS enabled",
  );
  expect(release.rows[0]?.enabled).toBe(false);
  // Only this disposable PGlite test database may override the source-owned
  // interlock to exercise the proposal's otherwise unreachable state machine.
  await db.exec(`
    CREATE OR REPLACE FUNCTION tsrg_private.binary_comment_vote_release_approved()
    RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $test$
      SELECT true;
    $test$;
  `);
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.query(
    "SELECT set_config('request.jwt.claims', $1, false)",
    [JSON.stringify({ role: "service_role" })],
  );
  await db.exec(`
    TRUNCATE public.comment_vote_operations,
             public.comment_votes,
             public.comment_vote_revisions,
             public.comment_author_position_snapshots,
             public.comments,
             public.weighted_vote_operations,
             public.weighted_vote_revisions,
             public.reactions
    CASCADE;
    UPDATE public.posts SET comment_count = 0;
  `);
});

describe("binary comment-vote proposal (disposable PGlite only)", () => {
  it("blocks SQL read and write RPCs when the database release interlock is false", async () => {
    await db.exec(`
      CREATE OR REPLACE FUNCTION tsrg_private.binary_comment_vote_release_approved()
      RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $test$
        SELECT false;
      $test$;
    `);

    await expect(ownCommentVote(bob)).rejects.toThrow(/not approved for release/i);
    await expect(setCommentVote(bob, "upvote", 0, op(90))).rejects.toThrow(/not approved for release/i);

    await db.exec(`
      CREATE OR REPLACE FUNCTION tsrg_private.binary_comment_vote_release_approved()
      RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $test$
        SELECT true;
      $test$;
    `);
  });

  it("captures the author's parent-post position once and preserves it on comment replay", async () => {
    await setPostVote(alice, "upvote", "life", 0, op(1));
    const created = await createComment(commentId);
    expect(created).toMatchObject({ id: commentId, replayed: false });
    expect(await authorPosition()).toBe("agree");

    await setPostVote(alice, null, null, 1, op(2));
    await setPostVote(alice, "downvote", "house", 2, op(3));
    const replay = await createComment(commentId);
    expect(replay).toMatchObject({ id: commentId, replayed: true });
    expect(await authorPosition()).toBe("agree");
  });

  it("captures the voter's parent-post position at vote time and does not rewrite it after a post-position change", async () => {
    await setPostVote(alice, "upvote", "life", 0, op(1));
    await setPostVote(bob, "downvote", "lunch", 0, op(2));
    await createComment(commentId);

    await setCommentVote(bob, "upvote", 0, op(3));
    const firstSnapshot = await db.query<{ position: string | null }>(
      "SELECT voter_parent_post_position AS position FROM public.comment_votes WHERE comment_id=$1 AND user_id=$2",
      [commentId, bob],
    );
    expect(firstSnapshot.rows[0].position).toBe("disagree");

    await setPostVote(bob, null, null, 1, op(4));
    await setPostVote(bob, "upvote", "house", 2, op(5));

    const unchanged = await db.query<{ position: string | null }>(
      "SELECT voter_parent_post_position AS position FROM public.comment_votes WHERE comment_id=$1 AND user_id=$2",
      [commentId, bob],
    );
    expect(unchanged.rows[0].position).toBe("disagree");

    // Product rule: remove first, then choose the opposite direction.
    const removedVote = await setCommentVote(bob, null, 1, op(6));
    expect(removedVote).toMatchObject({ revision: 2, direction: null });
    expect(await activeVoteCount()).toBe(0);

    await setCommentVote(bob, "downvote", 2, op(7));
    const changedVote = await db.query<{ position: string | null }>(
      "SELECT voter_parent_post_position AS position FROM public.comment_votes WHERE comment_id=$1 AND user_id=$2",
      [commentId, bob],
    );
    expect(changedVote.rows[0].position).toBe("agree");

    const receipts = await db.query<{ desired_direction: string; result_voter_parent_post_position: string | null }>(
      "SELECT desired_direction,result_voter_parent_post_position FROM public.comment_vote_operations WHERE user_id=$1 ORDER BY created_at,operation_id",
      [bob],
    );
    expect(receipts.rows.map(row => row.result_voter_parent_post_position)).toContain("disagree");
    expect(receipts.rows.map(row => row.result_voter_parent_post_position)).toContain("agree");
    expect(receipts.rows.map(row => row.desired_direction)).toEqual(["upvote", null, "downvote"]);
  });

  it("keeps missing or ambiguous post positions unknown, and ignores legacy tier provenance for raw position capture", async () => {
    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'upvote','mouth','legacy_default')",
      [bob],
    );
    await createComment("legacy-direction", "Legacy tier default is still a user-selected direction", bob);
    expect(await authorPosition("legacy-direction")).toBe("agree");

    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type) VALUES ('post','post-1',$1,'upvote'),('post','post-1',$1,'downvote')",
      [alice],
    );
    await createComment("ambiguous-author", "Conflicting legacy directions");
    expect(await authorPosition("ambiguous-author")).toBeNull();

    // Remove both seeded positions so the next voter has no parent-post stance.
    await db.query(
      "DELETE FROM public.reactions WHERE target_type='post' AND target_id='post-1' AND user_id IN ($1,$2)",
      [alice, bob],
    );
    await createComment("unknown-voter", "No parent-post position");
    await setCommentVote(bob, "upvote", 0, op(7), "unknown-voter");
    const unknown = await db.query<{ position: string | null }>(
      "SELECT voter_parent_post_position AS position FROM public.comment_votes WHERE comment_id='unknown-voter' AND user_id=$1",
      [bob],
    );
    expect(unknown.rows[0].position).toBeNull();
  });

  it("replays the same operation, rejects operation-ID reuse, and enforces revision CAS", async () => {
    await createComment(commentId);
    const first = await setCommentVote(bob, "upvote", 0, op(10));
    const replay = await setCommentVote(bob, "upvote", 0, op(10));
    expect(first).toMatchObject({ commentId, revision: 1, direction: "upvote", replayed: false });
    expect(replay).toMatchObject({ commentId, revision: 1, direction: "upvote", replayed: true });
    expect(await activeVoteCount()).toBe(1);

    await expect(setCommentVote(bob, "downvote", 0, op(11)))
      .rejects.toMatchObject({ code: "40001" });
    await expect(setCommentVote(bob, "downvote", 0, op(10)))
      .rejects.toMatchObject({ code: "23505" });

    const removeFirst = await setCommentVote(bob, null, 1, op(12));
    expect(removeFirst).toMatchObject({ revision: 2, direction: null, replayed: false });
    expect(await activeVoteCount()).toBe(0);

    const switched = await setCommentVote(bob, "downvote", 2, op(13));
    expect(switched).toMatchObject({ revision: 3, direction: "downvote", replayed: false });

    const removed = await setCommentVote(bob, null, 3, op(14));
    expect(removed).toMatchObject({ revision: 4, direction: null, replayed: false });
    expect(await activeVoteCount()).toBe(0);

    const oldReplay = await setCommentVote(bob, "upvote", 0, op(10));
    expect(oldReplay).toMatchObject({ revision: 1, direction: "upvote", replayed: true });
    expect(await ownCommentVote(bob)).toMatchObject({ revision: 4, direction: null });
  });

  it("treats repeated desired state as a no-op and prevents self-voting", async () => {
    await createComment(commentId);
    const first = await setCommentVote(bob, "upvote", 0, op(20));
    const noOp = await setCommentVote(bob, "upvote", 1, op(21));
    expect(first).toMatchObject({ revision: 1, direction: "upvote" });
    expect(noOp).toMatchObject({ revision: 1, direction: "upvote" });

    await expect(setCommentVote(alice, "upvote", 0, op(22)))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("keeps each account's own state separate", async () => {
    await createComment(commentId);
    await setCommentVote(bob, "downvote", 0, op(30));
    expect(await ownCommentVote(bob)).toMatchObject({ revision: 1, direction: "downvote" });
    expect(await ownCommentVote(alice)).toMatchObject({ revision: 0, direction: null });
  });

  it("keeps vote/snapshot tables private and exposes only service-role RPC execution", async () => {
    const privileges = await db.query<{
      anonSelect: boolean;
      authSelect: boolean;
      serviceSelect: boolean;
      serviceInsert: boolean;
      anonExecute: boolean;
      authExecute: boolean;
      serviceExecute: boolean;
      helperExecute: boolean;
      privateSchemaUsage: boolean;
      anonReadExecute: boolean;
      authReadExecute: boolean;
      commentsRls: boolean;
      votesRls: boolean;
      authorSnapshotsRls: boolean;
      revisionsRls: boolean;
      allVoteTablesRls: boolean;
      serviceNoDirectTableAccess: boolean;
      anonNoVoteTableSelect: boolean;
      authNoVoteTableSelect: boolean;
      anonPrivateSchemaUsage: boolean;
      authPrivateSchemaUsage: boolean;
      operationTierColumn: boolean;
      voteTierColumn: boolean;
      searchPath: string[];
    }>(`
      SELECT
        has_table_privilege('anon','public.comment_votes','SELECT') AS "anonSelect",
        has_table_privilege('authenticated','public.comment_votes','SELECT') AS "authSelect",
        has_table_privilege('service_role','public.comment_votes','SELECT') AS "serviceSelect",
        has_table_privilege('service_role','public.comment_votes','INSERT') AS "serviceInsert",
        has_function_privilege('anon','public.set_binary_comment_vote(uuid,text,text,bigint,uuid)','EXECUTE') AS "anonExecute",
        has_function_privilege('authenticated','public.set_binary_comment_vote(uuid,text,text,bigint,uuid)','EXECUTE') AS "authExecute",
        has_function_privilege('service_role','public.set_binary_comment_vote(uuid,text,text,bigint,uuid)','EXECUTE') AS "serviceExecute",
        has_function_privilege('service_role','tsrg_private.capture_parent_post_position(uuid,text)','EXECUTE') AS "helperExecute",
        has_schema_privilege('service_role','tsrg_private','USAGE') AS "privateSchemaUsage",
        has_function_privilege('anon','public.get_own_binary_comment_vote(uuid,text)','EXECUTE') AS "anonReadExecute",
        has_function_privilege('authenticated','public.get_own_binary_comment_vote(uuid,text)','EXECUTE') AS "authReadExecute",
        (SELECT relrowsecurity FROM pg_class WHERE oid='public.comment_votes'::regclass) AS "commentsRls",
        (SELECT relrowsecurity FROM pg_class WHERE oid='public.comment_author_position_snapshots'::regclass) AS "authorSnapshotsRls",
        (SELECT relrowsecurity FROM pg_class WHERE oid='public.comment_vote_operations'::regclass) AS "votesRls",
        (SELECT relrowsecurity FROM pg_class WHERE oid='public.comment_vote_revisions'::regclass) AS "revisionsRls",
        (
          SELECT count(*) = 4
          FROM pg_class
          WHERE oid IN (
            'public.comment_author_position_snapshots'::regclass,
            'public.comment_vote_revisions'::regclass,
            'public.comment_votes'::regclass,
            'public.comment_vote_operations'::regclass
          ) AND relrowsecurity
        ) AS "allVoteTablesRls",
        (
          NOT has_table_privilege('service_role','public.comment_author_position_snapshots','SELECT')
          AND NOT has_table_privilege('service_role','public.comment_author_position_snapshots','INSERT')
          AND NOT has_table_privilege('service_role','public.comment_author_position_snapshots','UPDATE')
          AND NOT has_table_privilege('service_role','public.comment_author_position_snapshots','DELETE')
          AND NOT has_table_privilege('service_role','public.comment_vote_revisions','SELECT')
          AND NOT has_table_privilege('service_role','public.comment_vote_revisions','INSERT')
          AND NOT has_table_privilege('service_role','public.comment_vote_revisions','UPDATE')
          AND NOT has_table_privilege('service_role','public.comment_vote_revisions','DELETE')
          AND NOT has_table_privilege('service_role','public.comment_votes','SELECT')
          AND NOT has_table_privilege('service_role','public.comment_votes','INSERT')
          AND NOT has_table_privilege('service_role','public.comment_votes','UPDATE')
          AND NOT has_table_privilege('service_role','public.comment_votes','DELETE')
          AND NOT has_table_privilege('service_role','public.comment_vote_operations','SELECT')
          AND NOT has_table_privilege('service_role','public.comment_vote_operations','INSERT')
          AND NOT has_table_privilege('service_role','public.comment_vote_operations','UPDATE')
          AND NOT has_table_privilege('service_role','public.comment_vote_operations','DELETE')
        ) AS "serviceNoDirectTableAccess",
        (
          NOT has_table_privilege('anon','public.comment_author_position_snapshots','SELECT')
          AND NOT has_table_privilege('anon','public.comment_vote_revisions','SELECT')
          AND NOT has_table_privilege('anon','public.comment_votes','SELECT')
          AND NOT has_table_privilege('anon','public.comment_vote_operations','SELECT')
        ) AS "anonNoVoteTableSelect",
        (
          NOT has_table_privilege('authenticated','public.comment_author_position_snapshots','SELECT')
          AND NOT has_table_privilege('authenticated','public.comment_vote_revisions','SELECT')
          AND NOT has_table_privilege('authenticated','public.comment_votes','SELECT')
          AND NOT has_table_privilege('authenticated','public.comment_vote_operations','SELECT')
        ) AS "authNoVoteTableSelect",
        has_schema_privilege('anon','tsrg_private','USAGE') AS "anonPrivateSchemaUsage",
        has_schema_privilege('authenticated','tsrg_private','USAGE') AS "authPrivateSchemaUsage",
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='comment_vote_operations' AND column_name='tier') AS "operationTierColumn",
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='comment_votes' AND column_name='tier') AS "voteTierColumn",
        (SELECT proconfig FROM pg_proc WHERE oid='public.set_binary_comment_vote(uuid,text,text,bigint,uuid)'::regprocedure) AS "searchPath"
    `);
    expect(privileges.rows[0]).toMatchObject({
      anonSelect: false,
      authSelect: false,
      serviceSelect: false,
      serviceInsert: false,
      anonExecute: false,
      authExecute: false,
      serviceExecute: true,
      helperExecute: false,
      privateSchemaUsage: false,
      anonReadExecute: false,
      authReadExecute: false,
      commentsRls: true,
      votesRls: true,
      authorSnapshotsRls: true,
      revisionsRls: true,
      allVoteTablesRls: true,
      serviceNoDirectTableAccess: true,
      anonNoVoteTableSelect: true,
      authNoVoteTableSelect: true,
      anonPrivateSchemaUsage: false,
      authPrivateSchemaUsage: false,
      operationTierColumn: false,
      voteTierColumn: false,
    });
    expect(privileges.rows[0].searchPath?.join(",")).toContain("search_path=pg_catalog, public");
  });

  it("rejects non-service JWT claims and non-null service-role subjects in both RPCs", async () => {
    await createComment(commentId);

    await db.query(
      "SELECT set_config('request.jwt.claims', $1, false)",
      [JSON.stringify({ role: "authenticated", sub: bob })],
    );
    await expect(setCommentVote(bob, "upvote", 0, op(39)))
      .rejects.toMatchObject({ code: "42501" });
    await expect(ownCommentVote(bob))
      .rejects.toMatchObject({ code: "42501" });

    await db.query(
      "SELECT set_config('request.jwt.claims', $1, false)",
      [JSON.stringify({ role: "service_role", sub: bob })],
    );
    await expect(setCommentVote(bob, "upvote", 0, op(39)))
      .rejects.toMatchObject({ code: "42501" });
    await expect(ownCommentVote(bob))
      .rejects.toMatchObject({ code: "42501" });

    await db.query(
      "SELECT set_config('request.jwt.claims', $1, false)",
      [JSON.stringify({ role: "service_role" })],
    );
    await expect(setCommentVote(bob, "upvote", 0, op(39)))
      .resolves.toMatchObject({ direction: "upvote", revision: 1 });
    await expect(ownCommentVote(bob))
      .resolves.toMatchObject({ direction: "upvote", revision: 1 });
  });

  it("rejects attempts to rewrite immutable author snapshots and operation receipts", async () => {
    await createComment(commentId);
    await expect(db.query(
      "UPDATE public.comment_author_position_snapshots SET author_position='disagree' WHERE comment_id=$1",
      [commentId],
    )).rejects.toMatchObject({ code: "23514" });

    await setCommentVote(bob, "upvote", 0, op(40));
    await expect(db.query(
      "UPDATE public.comment_vote_operations SET result_direction='downvote' WHERE user_id=$1 AND operation_id=$2",
      [bob, op(40)],
    )).rejects.toMatchObject({ code: "23514" });
  });
});
