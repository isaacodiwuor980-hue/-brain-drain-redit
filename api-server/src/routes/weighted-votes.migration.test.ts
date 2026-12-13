import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const op1 = "10000000-0000-4000-8000-000000000001";
const op2 = "10000000-0000-4000-8000-000000000002";
const op3 = "10000000-0000-4000-8000-000000000003";
const op4 = "10000000-0000-4000-8000-000000000004";

let db: PGlite;

async function scalar<T>(sql: string, params: unknown[] = []): Promise<T> {
  const response = await db.query<{ value: T }>(sql, params);
  return response.rows[0].value;
}

async function vote(
  userId: string,
  targetType: "post" | "comment",
  targetId: string,
  direction: "upvote" | "downvote" | null,
  tier: "mouth" | "lunch" | "house" | "life" | null,
  revision: number,
  operationId: string,
) {
  return scalar<Record<string, unknown>>(
    "SELECT public.set_weighted_reaction_two_step($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::bigint,$7::uuid) AS value",
    [userId, targetType, targetId, direction, tier, revision, operationId],
  );
}

async function ownState(userId: string, targetType: "post" | "comment", targetId: string) {
  return scalar<Record<string, unknown>>(
    "SELECT public.get_weighted_reaction_state($1::uuid,$2::text,$3::text) AS value",
    [userId, targetType, targetId],
  );
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE TABLE public.posts (id text PRIMARY KEY);
    CREATE TABLE public.comments (
      id text PRIMARY KEY,
      post_id text NOT NULL REFERENCES public.posts(id),
      deleted_at timestamptz
    );
    CREATE TABLE public.reactions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_type text NOT NULL,
      target_id text NOT NULL,
      user_id uuid NOT NULL REFERENCES auth.users(id),
      reaction_type text NOT NULL,
      tier text,
      reaction_tier_source text NOT NULL DEFAULT 'legacy_default'
    );
    -- Synthetic legacy writers mirror the objects created by migrations
    -- 0009 and 0011. The v2 migration must revoke them on an upgrade path.
    CREATE TABLE public.tiered_post_votes (id text PRIMARY KEY);
    GRANT ALL ON TABLE public.tiered_post_votes TO service_role;
    CREATE FUNCTION public.preview_reaction_state(uuid,text,text)
      RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
    CREATE FUNCTION public.set_tiered_post_vote(text,text,text,text)
      RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
    GRANT EXECUTE ON FUNCTION public.preview_reaction_state(uuid,text,text) TO service_role;
    GRANT EXECUTE ON FUNCTION public.set_tiered_post_vote(text,text,text,text) TO service_role;
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002');
    INSERT INTO public.posts(id) VALUES ('post-1');
    INSERT INTO public.comments(id,post_id) VALUES
      ('comment-1','post-1'),
      ('comment-deleted','post-1');
    UPDATE public.comments SET deleted_at = now() WHERE id = 'comment-deleted';
  `);
  await db.exec(await readFile("supabase/migrations/0024_versioned_two_step_weighted_reactions.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec(`
    TRUNCATE public.weighted_vote_operations, public.weighted_vote_revisions, public.reactions;
  `);
});

describe("versioned two-step weighted reaction migration (disposable PGlite)", () => {
  it("records a vote and safely replays an identical operation", async () => {
    const created = await vote(alice, "post", "post-1", "upvote", "life", 0, op1);
    expect(created).toMatchObject({
      targetType: "post", targetId: "post-1", revision: 1,
      direction: "upvote", tier: "life", replayed: false,
    });

    const replay = await vote(alice, "post", "post-1", "upvote", "life", 0, op1);
    expect(replay).toMatchObject({ revision: 1, direction: "upvote", tier: "life", replayed: true });

    const rows = await db.query("SELECT target_type,target_id,user_id,reaction_type,tier,reaction_tier_source FROM public.reactions");
    expect(rows.rows).toEqual([{
      target_type: "post", target_id: "post-1", user_id: alice,
      reaction_type: "upvote", tier: "life", reaction_tier_source: "explicit_choice",
    }]);
  });

  it("requires a separate removal before changing direction or confidence tier", async () => {
    await vote(alice, "post", "post-1", "upvote", "life", 0, op1);
    await expect(vote(alice, "post", "post-1", "downvote", "house", 1, op2))
      .rejects.toMatchObject({ code: "23514" });
    await expect(vote(alice, "post", "post-1", "upvote", "house", 1, op2))
      .rejects.toMatchObject({ code: "23514" });

    const removed = await vote(alice, "post", "post-1", null, null, 1, op2);
    expect(removed).toMatchObject({ revision: 2, direction: null, tier: null, replayed: false });
    const selected = await vote(alice, "post", "post-1", "downvote", "house", 2, op3);
    expect(selected).toMatchObject({ revision: 3, direction: "downvote", tier: "house", replayed: false });
    expect(await ownState(alice, "post", "post-1")).toMatchObject({
      status: "ready", revision: 3, reaction: { direction: "downvote", tier: "house" },
    });
  });

  it("rejects stale revisions and operation IDs reused for another intent", async () => {
    await vote(alice, "post", "post-1", "upvote", "mouth", 0, op1);
    await expect(vote(alice, "post", "post-1", null, null, 0, op2))
      .rejects.toMatchObject({ code: "40001" });
    await expect(vote(alice, "post", "post-1", "downvote", "mouth", 0, op1))
      .rejects.toMatchObject({ code: "23505" });
  });

  it("returns only the caller's own state without aggregates or voter identities", async () => {
    await vote(alice, "post", "post-1", "upvote", "lunch", 0, op1);
    const own = await ownState(alice, "post", "post-1");
    const other = await ownState(bob, "post", "post-1");
    expect(own).toEqual({
      targetType: "post", targetId: "post-1", revision: 1,
      status: "ready", reaction: { direction: "upvote", tier: "lunch" },
    });
    expect(other).toEqual({
      targetType: "post", targetId: "post-1", revision: 0,
      status: "ready", reaction: null,
    });
    expect(JSON.stringify(own)).not.toMatch(/count|score|voter|aggregate/i);
  });

  it("marks legacy votes for review and blocks deleted or missing targets", async () => {
    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'upvote','life','legacy_default')",
      [bob],
    );
    expect(await ownState(bob, "post", "post-1")).toMatchObject({ status: "needs_review", reaction: null });
    await expect(vote(bob, "post", "post-1", null, null, 0, op4))
      .rejects.toMatchObject({ code: "23514" });
    await expect(ownState(alice, "comment", "comment-deleted"))
      .rejects.toMatchObject({ code: "P0002" });
    await expect(ownState(alice, "post", "missing"))
      .rejects.toMatchObject({ code: "P0002" });
  });

  // Characterization only: the current SQL migration still accepts comments.
  // HTTP API and client contracts are post-only; this test is not release approval.
  it("characterizes the legacy SQL gap: comment targets remain accepted by migration 0024", async () => {
    const postVote = await vote(alice, "post", "post-1", "upvote", "house", 0, op1);
    const commentVote = await vote(alice, "comment", "comment-1", "downvote", "lunch", 0, op2);
    expect(postVote).toMatchObject({ targetType: "post", revision: 1 });
    expect(commentVote).toMatchObject({ targetType: "comment", revision: 1 });
    expect(await ownState(alice, "comment", "comment-1")).toMatchObject({
      reaction: { direction: "downvote", tier: "lunch" },
    });
  });

  it("revokes direct browser/service-role mutation and exposes only server RPC execution", async () => {
    const grants = await db.query<{
      anonSelect: boolean;
      authSelect: boolean;
      serviceSelect: boolean;
      serviceInsert: boolean;
      authExecute: boolean;
      serviceExecute: boolean;
      legacyExists: boolean;
      legacyExecute: boolean;
      previewExecute: boolean;
      tieredSetterExecute: boolean;
      tieredTableSelect: boolean;
      tieredTableInsert: boolean;
    }>(`
      SELECT
        has_table_privilege('anon','public.reactions','SELECT') AS "anonSelect",
        has_table_privilege('authenticated','public.reactions','SELECT') AS "authSelect",
        has_table_privilege('service_role','public.reactions','SELECT') AS "serviceSelect",
        has_table_privilege('service_role','public.reactions','INSERT') AS "serviceInsert",
        has_function_privilege('authenticated','public.set_weighted_reaction_two_step(uuid,text,text,text,text,bigint,uuid)','EXECUTE') AS "authExecute",
        has_function_privilege('service_role','public.set_weighted_reaction_two_step(uuid,text,text,text,text,bigint,uuid)','EXECUTE') AS "serviceExecute",
        to_regprocedure('public.toggle_weighted_reaction(uuid,text,text,text,text)') IS NOT NULL AS "legacyExists",
        CASE
          WHEN to_regprocedure('public.toggle_weighted_reaction(uuid,text,text,text,text)') IS NULL THEN false
          ELSE has_function_privilege('service_role', to_regprocedure('public.toggle_weighted_reaction(uuid,text,text,text,text)'), 'EXECUTE')
        END AS "legacyExecute",
        has_function_privilege('service_role','public.preview_reaction_state(uuid,text,text)','EXECUTE') AS "previewExecute",
        has_function_privilege('service_role','public.set_tiered_post_vote(text,text,text,text)','EXECUTE') AS "tieredSetterExecute",
        has_table_privilege('service_role','public.tiered_post_votes','SELECT') AS "tieredTableSelect",
        has_table_privilege('service_role','public.tiered_post_votes','INSERT') AS "tieredTableInsert"
    `);
    expect(grants.rows[0]).toEqual({
      anonSelect: false,
      authSelect: false,
      serviceSelect: true,
      serviceInsert: false,
      authExecute: false,
      serviceExecute: true,
      legacyExists: false,
      legacyExecute: false,
      previewExecute: false,
      tieredSetterExecute: false,
      tieredTableSelect: false,
      tieredTableInsert: false,
    });
  });
});
