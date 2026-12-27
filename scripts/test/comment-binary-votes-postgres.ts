import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Pool, type PoolClient } from "pg";

const connectionString = process.env.PG_TEST_URL;
if (!connectionString) throw new Error("PG_TEST_URL is required");
const pool = new Pool({ connectionString, max: 24, connectionTimeoutMillis: 5000, idleTimeoutMillis: 5000 });
const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const postId = "post-1";
const opId = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");

type Direction = "upvote" | "downvote" | null;
type Tier = "mouth" | "lunch" | "house" | "life" | null;
type VoteResult = { commentId?: string; revision?: number; direction?: Direction; replayed?: boolean };

async function asService<T>(work: (client: PoolClient) => Promise<T>, claims: Record<string, unknown> = { role: "service_role" }): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE service_role");
    await client.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function expectCode(work: () => Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(work, (error: unknown) => {
    assert.equal((error as { code?: string }).code, code);
    return true;
  });
}

async function scalar<T>(sql: string, values: unknown[] = []): Promise<T> {
  const result = await pool.query<{ value: T }>(sql, values);
  return result.rows[0].value;
}

async function postVote(userId: string, dir: Direction, tier: Tier, rev: number, operationId: string) {
  return asService(async client => {
    const result = await client.query<{ value: Record<string, unknown> }>(
      "SELECT public.set_weighted_reaction_two_step($1::uuid,'post',$2::text,$3::text,$4::text,$5::bigint,$6::uuid) AS value",
      [userId, postId, dir, tier, rev, operationId],
    );
    return result.rows[0].value;
  });
}

async function createComment(id: string, authorId = alice, content = "PostgreSQL contract comment") {
  return asService(async client => {
    const result = await client.query<{ value: Record<string, unknown> }>(
      "SELECT public.create_post_comment_idempotent($1::uuid,$2::text,$3::text,NULL,$4::text) AS value",
      [authorId, id, postId, content],
    );
    return result.rows[0].value;
  });
}

async function commentVote(userId: string, commentId: string, dir: Direction, rev: number, operationId: string): Promise<VoteResult> {
  return asService(async client => {
    const result = await client.query<{ value: VoteResult }>(
      "SELECT public.set_binary_comment_vote($1::uuid,$2::text,$3::text,$4::bigint,$5::uuid) AS value",
      [userId, commentId, dir, rev, operationId],
    );
    return result.rows[0].value;
  });
}

async function ownVote(userId: string, commentId: string): Promise<VoteResult> {
  return asService(async client => {
    const result = await client.query<{ value: VoteResult }>(
      "SELECT public.get_own_binary_comment_vote($1::uuid,$2::text) AS value",
      [userId, commentId],
    );
    return result.rows[0].value;
  });
}

async function setupDatabase(): Promise<void> {
  await pool.query("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;");
  await pool.query("CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public TO PUBLIC;");
  await pool.query("CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $jwt$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $jwt$;");
  await pool.query("CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $jwt$ SELECT nullif(auth.jwt() ->> 'sub', '')::uuid $jwt$;");
  await pool.query("CREATE TABLE auth.users(id uuid PRIMARY KEY);");
  await pool.query("CREATE TABLE public.posts(id text PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id), comment_count integer NOT NULL DEFAULT 0);");
  await pool.query("CREATE TABLE public.comments(id text PRIMARY KEY, post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE, parent_id text REFERENCES public.comments(id) ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES auth.users(id), content text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), edited_at timestamptz, deleted_at timestamptz, is_pinned boolean NOT NULL DEFAULT false);");
  await pool.query("CREATE INDEX comments_parent_idx ON public.comments(parent_id); CREATE INDEX idx_comments_parent_id ON public.comments(parent_id);");
  await pool.query("CREATE TABLE public.reactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), target_type text NOT NULL, target_id text NOT NULL, user_id uuid NOT NULL REFERENCES auth.users(id), reaction_type text NOT NULL CHECK (reaction_type IN ('upvote','downvote','repost')), tier text, reaction_tier_source text NOT NULL DEFAULT 'legacy_default' CHECK (reaction_tier_source IN ('legacy_default','explicit_choice')), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(target_type,target_id,user_id,reaction_type));");
  await pool.query("INSERT INTO auth.users(id) VALUES ($1), ($2)", [alice, bob]);
  await pool.query("INSERT INTO public.posts(id,user_id) VALUES ($1,$2)", [postId, alice]);

  for (const path of [
    "supabase/migrations/0024_versioned_two_step_weighted_reactions.sql",
    "supabase/migrations/0025_repair_comment_count_and_idempotency.sql",
    "supabase/proposals/0067_post_only_weighted_reaction_rpc.sql",
    "supabase/proposals/comment_binary_votes_v1.sql",
  ]) await pool.query(await readFile(path, "utf8"));

  // Prove the proposal ships with the release interlock disabled. Only after
  // this assertion, override it in this disposable PostgreSQL test database
  // so snapshot, concurrency and state-machine tests can exercise the RPCs.
  assert.equal(
    await scalar<boolean>("SELECT tsrg_private.binary_comment_vote_release_approved() AS value"),
    false,
    "binary comment-vote SQL must default to release-disabled",
  );

  // The release interlock blocks voting and stance collection, not the ordinary
  // comment-writing path. Verify a new comment commits without a snapshot.
  const gateOffComment = "pg-release-gate-off";
  await createComment(gateOffComment);
  assert.equal(
    await scalar<number>(
      "SELECT count(*)::int AS value FROM public.comments WHERE id=$1",
      [gateOffComment],
    ),
    1,
  );
  assert.equal(
    await scalar<number>(
      "SELECT count(*)::int AS value FROM public.comment_author_position_snapshots WHERE comment_id=$1",
      [gateOffComment],
    ),
    0,
  );
  await expectCode(
    () => commentVote(bob, gateOffComment, "upvote", 0, opId(900)),
    "42501",
  );
  await expectCode(() => ownVote(bob, gateOffComment), "42501");
  for (const table of [
    "public.comment_vote_revisions",
    "public.comment_votes",
    "public.comment_vote_operations",
  ]) {
    assert.equal(
      await scalar<number>("SELECT count(*)::int AS value FROM " + table + " WHERE comment_id=$1", [gateOffComment]),
      0,
      `default-off comment vote gate must not mutate ${table}`,
    );
  }

  await pool.query(`
    CREATE OR REPLACE FUNCTION tsrg_private.binary_comment_vote_release_approved()
    RETURNS boolean
    LANGUAGE sql
    IMMUTABLE
    SET search_path = ''
    AS $function$
      SELECT true;
    $function$;
  `);
  assert.equal(
    await scalar<boolean>("SELECT tsrg_private.binary_comment_vote_release_approved() AS value"),
    true,
    "only the disposable test database may override the interlock",
  );
}

async function testSnapshots(): Promise<void> {
  await postVote(alice, "upvote", "life", 0, opId(1));
  const commentId = "pg-snapshot-author";
  assert.equal((await createComment(commentId)).replayed, false);
  assert.equal(await scalar<string | null>("SELECT author_position AS value FROM public.comment_author_position_snapshots WHERE comment_id=$1", [commentId]), "agree");

  await postVote(alice, null, null, 1, opId(2));
  await postVote(alice, "downvote", "house", 2, opId(3));
  assert.equal((await createComment(commentId)).replayed, true);
  assert.equal(await scalar<string | null>("SELECT author_position AS value FROM public.comment_author_position_snapshots WHERE comment_id=$1", [commentId]), "agree");

  await postVote(bob, "downvote", "lunch", 0, opId(4));
  const voterComment = "pg-snapshot-voter";
  await createComment(voterComment);
  await commentVote(bob, voterComment, "upvote", 0, opId(5));
  const voterPosition = () => scalar<string | null>("SELECT voter_parent_post_position AS value FROM public.comment_votes WHERE comment_id=$1 AND user_id=$2", [voterComment, bob]);
  assert.equal(await voterPosition(), "disagree");

  await postVote(bob, null, null, 1, opId(6));
  await postVote(bob, "upvote", "house", 2, opId(7));
  assert.equal(await voterPosition(), "disagree");

  // Direction changes require a separate removal operation before reselection.
  await commentVote(bob, voterComment, null, 1, opId(8));
  assert.equal(
    await scalar<number>(
      "SELECT count(*)::int AS value FROM public.comment_votes WHERE comment_id=$1 AND user_id=$2",
      [voterComment, bob],
    ),
    0,
  );
  await commentVote(bob, voterComment, "downvote", 2, opId(9));
  assert.equal(await voterPosition(), "agree");

  const history = await pool.query<{ result_voter_parent_post_position: string | null }>(
    "SELECT result_voter_parent_post_position FROM public.comment_vote_operations WHERE user_id=$1 AND comment_id=$2 ORDER BY operation_id",
    [bob, voterComment],
  );
  assert.deepEqual(history.rows.map((row) => row.result_voter_parent_post_position), ["disagree", null, "agree"]);
}

async function testConcurrentRetry(): Promise<void> {
  const commentId = "pg-parallel-retry";
  await createComment(commentId);
  const count = 24;
  const operationId = opId(20);
  const results = await Promise.all(Array.from({ length: count }, () => commentVote(bob, commentId, "upvote", 0, operationId)));
  assert.equal(results.filter(result => result.replayed === false).length, 1);
  assert.equal(results.filter(result => result.replayed === true).length, count - 1);
  assert.ok(results.every(result => result.commentId === commentId && result.revision === 1 && result.direction === "upvote"));
  assert.equal(await scalar<number>("SELECT count(*)::int AS value FROM public.comment_votes WHERE comment_id=$1 AND user_id=$2", [commentId, bob]), 1);
  assert.equal(await scalar<number>("SELECT count(*)::int AS value FROM public.comment_vote_operations WHERE comment_id=$1 AND user_id=$2", [commentId, bob]), 1);
  const original = await commentVote(bob, commentId, "upvote", 0, operationId);
  assert.equal(original.replayed, true);
  assert.equal(original.revision, 1);
}

async function testRevisionRace(): Promise<void> {
  const commentId = "pg-parallel-cas";
  await createComment(commentId);
  await commentVote(bob, commentId, "upvote", 0, opId(30));
  const results = await Promise.allSettled([
    commentVote(bob, commentId, "downvote", 1, opId(31)),
    commentVote(bob, commentId, null, 1, opId(32)),
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const rejected = results.filter(result => result.status === "rejected") as PromiseRejectedResult[];
  assert.equal(rejected.length, 1);
  assert.ok(["40001", "P1001"].includes((rejected[0].reason as { code?: string }).code ?? ""));
  assert.equal((await ownVote(bob, commentId)).revision, 2);
  await expectCode(() => commentVote(bob, commentId, "downvote", 0, opId(30)), "23505");
}

async function testTwoStepDirectionChange(): Promise<void> {
  const commentId = "pg-two-step-direction";
  await createComment(commentId);

  const first = await commentVote(bob, commentId, "upvote", 0, opId(50));
  assert.equal(first.revision, 1);
  assert.equal(first.direction, "upvote");

  await expectCode(
    () => commentVote(bob, commentId, "downvote", 1, opId(51)),
    "P1001",
  );
  assert.deepEqual(await ownVote(bob, commentId), {
    commentId,
    revision: 1,
    direction: "upvote",
  });
  assert.equal(
    await scalar<number>(
      "SELECT count(*)::int AS value FROM public.comment_vote_operations WHERE user_id=$1 AND operation_id=$2",
      [bob, opId(51)],
    ),
    0,
  );

  const removed = await commentVote(bob, commentId, null, 1, opId(52));
  assert.equal(removed.revision, 2);
  assert.equal(removed.direction, null);

  const selectedDown = await commentVote(bob, commentId, "downvote", 2, opId(53));
  assert.equal(selectedDown.revision, 3);
  assert.equal(selectedDown.direction, "downvote");

  await expectCode(
    () => commentVote(bob, commentId, "upvote", 3, opId(54)),
    "P1001",
  );
  assert.deepEqual(await ownVote(bob, commentId), {
    commentId,
    revision: 3,
    direction: "downvote",
  });

  const removedAgain = await commentVote(bob, commentId, null, 3, opId(55));
  assert.equal(removedAgain.revision, 4);
  const selectedUp = await commentVote(bob, commentId, "upvote", 4, opId(56));
  assert.equal(selectedUp.revision, 5);
  assert.equal(selectedUp.direction, "upvote");
}

async function testDeletedTargetDoesNotReplayReceipt(): Promise<void> {
  const commentId = "pg-deleted-replay";
  const operationId = opId(60);
  await createComment(commentId);
  const created = await commentVote(bob, commentId, "upvote", 0, operationId);
  assert.equal(created.revision, 1);

  await pool.query("UPDATE public.comments SET deleted_at=now() WHERE id=$1", [commentId]);

  await expectCode(
    () => commentVote(bob, commentId, "upvote", 0, operationId),
    "P0002",
  );
  await expectCode(() => ownVote(bob, commentId), "P0002");
  assert.equal(
    await scalar<number>(
      "SELECT count(*)::int AS value FROM public.comment_votes WHERE comment_id=$1 AND user_id=$2",
      [commentId, bob],
    ),
    1,
  );
  assert.equal(
    await scalar<number>(
      "SELECT count(*)::int AS value FROM public.comment_vote_operations WHERE comment_id=$1 AND user_id=$2",
      [commentId, bob],
    ),
    1,
  );
}

async function testAuthorization(): Promise<void> {
  const commentId = "pg-authorization";
  await createComment(commentId);

  await expectCode(
    () => asService(client => client.query("SELECT public.set_binary_comment_vote($1,$2,'upvote',0,$3)", [bob, commentId, opId(40)]), { role: "authenticated", sub: bob }),
    "42501",
  );
  await expectCode(
    () => asService(client => client.query("SELECT public.get_own_binary_comment_vote($1,$2)", [bob, commentId]), { role: "authenticated", sub: bob }),
    "42501",
  );
  await expectCode(
    () => asService(client => client.query("SELECT public.set_binary_comment_vote($1,$2,'upvote',0,$3)", [bob, commentId, opId(41)]), { role: "service_role", sub: bob }),
    "42501",
  );
  await expectCode(() => commentVote(alice, commentId, "upvote", 0, opId(42)), "42501");

  for (const table of ["public.comment_author_position_snapshots", "public.comment_vote_revisions", "public.comment_votes", "public.comment_vote_operations"]) {
    await expectCode(() => asService(client => client.query("SELECT * FROM " + table + " LIMIT 1")), "42501");
  }

  const grants = await pool.query<{
    allrls: boolean;
    no_service_direct_select: boolean;
    service_execute: boolean;
    anon_execute: boolean;
    auth_execute: boolean;
    helper_execute: boolean;
  }>(
    "SELECT " +
    "(SELECT count(*) = 4 FROM pg_class WHERE oid IN ('public.comment_author_position_snapshots'::regclass,'public.comment_vote_revisions'::regclass,'public.comment_votes'::regclass,'public.comment_vote_operations'::regclass) AND relrowsecurity) AS allrls, " +
    "(NOT has_table_privilege('service_role','public.comment_author_position_snapshots','SELECT') AND NOT has_table_privilege('service_role','public.comment_vote_revisions','SELECT') AND NOT has_table_privilege('service_role','public.comment_votes','SELECT') AND NOT has_table_privilege('service_role','public.comment_vote_operations','SELECT')) AS no_service_direct_select, " +
    "has_function_privilege('service_role','public.set_binary_comment_vote(uuid,text,text,bigint,uuid)','EXECUTE') AS service_execute, " +
    "has_function_privilege('anon','public.set_binary_comment_vote(uuid,text,text,bigint,uuid)','EXECUTE') AS anon_execute, " +
    "has_function_privilege('authenticated','public.set_binary_comment_vote(uuid,text,text,bigint,uuid)','EXECUTE') AS auth_execute, " +
    "has_function_privilege('service_role','tsrg_private.capture_parent_post_position(uuid,text)','EXECUTE') AS helper_execute"
  );

  assert.equal(grants.rows[0].allrls, true);
  assert.equal(grants.rows[0].no_service_direct_select, true);
  assert.equal(grants.rows[0].service_execute, true);
  assert.equal(grants.rows[0].anon_execute, false);
  assert.equal(grants.rows[0].auth_execute, false);
  assert.equal(grants.rows[0].helper_execute, false);
}

async function main(): Promise<void> {
  try {
    await setupDatabase();
    await testSnapshots();
    await testConcurrentRetry();
    await testRevisionRace();
    await testTwoStepDirectionChange();
    await testDeletedTargetDoesNotReplayReceipt();
    await testAuthorization();
    process.stdout.write("PASS: PostgreSQL 17 binary comment-vote snapshots, concurrent replay, CAS and authorization.\n");
  } finally {
    await pool.end();
  }
}

await main();
