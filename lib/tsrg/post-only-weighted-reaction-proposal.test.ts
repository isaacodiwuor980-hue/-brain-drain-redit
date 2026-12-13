import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const postId = "post-1";
const commentId = "comment-1";
const firstOperation = "10000000-0000-4000-8000-000000000001";

let db: PGlite;

async function setVote(targetType: string, targetId: string, direction: string, tier: string, revision: number, operationId: string) {
  const result = await db.query<{ value: Record<string, unknown> }>(
    "SELECT public.set_weighted_reaction_two_step($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::bigint,$7::uuid) AS value",
    [alice, targetType, targetId, direction, tier, revision, operationId],
  );
  return result.rows[0].value;
}

async function getState(targetType: string, targetId: string) {
  const result = await db.query<{ value: Record<string, unknown> }>(
    "SELECT public.get_weighted_reaction_state($1::uuid,$2::text,$3::text) AS value",
    [alice, targetType, targetId],
  );
  return result.rows[0].value;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; " +
    "CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY); " +
    "CREATE TABLE public.posts (id text PRIMARY KEY); " +
    "CREATE TABLE public.comments (id text PRIMARY KEY, post_id text NOT NULL REFERENCES public.posts(id), deleted_at timestamptz); " +
    "CREATE TABLE public.reactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), target_type text NOT NULL, target_id text NOT NULL, user_id uuid NOT NULL REFERENCES auth.users(id), reaction_type text NOT NULL, tier text, reaction_tier_source text NOT NULL DEFAULT 'legacy_default'); " +
    "INSERT INTO auth.users(id) VALUES ('00000000-0000-4000-8000-000000000001'); " +
    "INSERT INTO public.posts(id) VALUES ('post-1'), ('post-2'); " +
    "INSERT INTO public.comments(id,post_id) VALUES ('comment-1','post-1');"
  );
  await db.exec(await readFile("supabase/migrations/0024_versioned_two_step_weighted_reactions.sql", "utf8"));
  await db.exec(await readFile("supabase/proposals/0067_post_only_weighted_reaction_rpc.sql", "utf8"));
  const release = await db.query<{ enabled: boolean }>(
    "SELECT tsrg_private.weighted_post_vote_release_approved() AS enabled",
  );
  expect(release.rows[0]?.enabled).toBe(false);
  // Only this disposable PGlite database may exercise the enabled state.
  await db.exec(`
    CREATE OR REPLACE FUNCTION tsrg_private.weighted_post_vote_release_approved()
    RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $test$
      SELECT true;
    $test$;
  `);
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec("TRUNCATE public.weighted_vote_operations, public.weighted_vote_revisions, public.reactions;");
});

describe("unapplied post-only weighted-vote RPC proposal (disposable PGlite)", () => {
  it("blocks valid post writes while the database release interlock is false", async () => {
    await db.exec(`
      CREATE OR REPLACE FUNCTION tsrg_private.weighted_post_vote_release_approved()
      RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $test$
        SELECT false;
      $test$;
    `);
    await expect(setVote("post", postId, "upvote", "life", 0, firstOperation))
      .rejects.toThrow(/not approved for release/i);
    await db.exec(`
      CREATE OR REPLACE FUNCTION tsrg_private.weighted_post_vote_release_approved()
      RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $test$
        SELECT true;
      $test$;
    `);
  });

  it("continues to support weighted post voting and own-state reads", async () => {
    const result = await setVote("post", postId, "upvote", "life", 0, firstOperation);
    expect(result).toMatchObject({ targetType: "post", targetId: postId, revision: 1, direction: "upvote", tier: "life", replayed: false });
    expect(await getState("post", postId)).toMatchObject({ status: "ready", revision: 1, reaction: { direction: "upvote", tier: "life" } });
  });

  it("rejects weighted comment reads and writes at the database function boundary", async () => {
    await expect(getState("comment", commentId)).rejects.toMatchObject({ code: "22023" });
    await expect(setVote("comment", commentId, "upvote", "life", 0, firstOperation)).rejects.toMatchObject({ code: "22023" });
    const revisions = await db.query("SELECT count(*)::int AS count FROM public.weighted_vote_revisions");
    const operations = await db.query("SELECT count(*)::int AS count FROM public.weighted_vote_operations");
    const reactions = await db.query("SELECT count(*)::int AS count FROM public.reactions");
    expect(revisions.rows[0].count).toBe(0);
    expect(operations.rows[0].count).toBe(0);
    expect(reactions.rows[0].count).toBe(0);
  });

  it("replays completed post operations and rejects reused IDs with different intent", async () => {
    const created = await setVote("post", postId, "upvote", "life", 0, firstOperation);
    const replayed = await setVote("post", postId, "upvote", "life", 0, firstOperation);
    expect(created).toMatchObject({ revision: 1, replayed: false });
    expect(replayed).toMatchObject({ revision: 1, replayed: true });
    await expect(setVote("post", "post-2", "downvote", "house", 0, firstOperation)).rejects.toMatchObject({ code: "23505" });
    const reactions = await db.query("SELECT count(*)::int AS count FROM public.reactions");
    expect(reactions.rows[0].count).toBe(1);
  });

  it("keeps SECURITY DEFINER search path and service-role-only execution", async () => {
    const result = await db.query<{ prosecdef: boolean; config: string[]; anon_exec: boolean; authenticated_exec: boolean; service_exec: boolean; source_has_advisory_lock: boolean }>(
      "SELECT p.prosecdef, p.proconfig AS config, " +
      "has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec, " +
      "has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec, " +
      "has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec, " +
      "position('pg_advisory_xact_lock' in pg_get_functiondef(p.oid)) > 0 AS source_has_advisory_lock " +
      "FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
      "WHERE n.nspname='public' AND p.proname='set_weighted_reaction_two_step'"
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].prosecdef).toBe(true);
    expect(result.rows[0].config?.join(",")).toContain("search_path=pg_catalog, public");
    expect(result.rows[0].anon_exec).toBe(false);
    expect(result.rows[0].authenticated_exec).toBe(false);
    expect(result.rows[0].service_exec).toBe(true);
    expect(result.rows[0].source_has_advisory_lock).toBe(true);
  });
});
