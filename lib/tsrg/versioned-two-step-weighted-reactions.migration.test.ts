import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const operation = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(
      id uuid PRIMARY KEY,
      deleted_at timestamptz,
      banned_until timestamptz,
      is_anonymous boolean NOT NULL DEFAULT false
    );
    CREATE SCHEMA private;
    CREATE TABLE public.posts(
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES auth.users(id),
      visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('private','public','circle')),
      community_id text
    );
    CREATE TABLE public.comments(
      id text PRIMARY KEY,
      post_id text NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
      deleted_at timestamptz
    );
    CREATE TABLE public.post_moderation_state(
      post_id text PRIMARY KEY REFERENCES public.posts(id) ON DELETE CASCADE,
      status text NOT NULL
    );
    CREATE TABLE public.user_blocks(
      blocker_id uuid NOT NULL REFERENCES auth.users(id),
      blocked_id uuid NOT NULL REFERENCES auth.users(id),
      PRIMARY KEY (blocker_id, blocked_id)
    );
    CREATE TABLE public.communities(id text PRIMARY KEY, is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE public.community_members(
      community_id text NOT NULL REFERENCES public.communities(id),
      user_id uuid NOT NULL REFERENCES auth.users(id),
      membership_status text NOT NULL DEFAULT 'active',
      PRIMARY KEY (community_id, user_id)
    );
    CREATE FUNCTION private.can_view_post_v1(p_post_id text, p_viewer_id uuid)
    RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER
    SET search_path = pg_catalog, public, auth
    AS $can_view$
      SELECT EXISTS (
        SELECT 1
        FROM public.posts post
        JOIN auth.users author ON author.id = post.user_id
        JOIN public.post_moderation_state moderation ON moderation.post_id = post.id
        WHERE post.id = p_post_id
          AND author.deleted_at IS NULL
          AND (author.banned_until IS NULL OR author.banned_until <= now())
          AND author.is_anonymous IS NOT TRUE
          AND (
            p_viewer_id IS NULL
            OR EXISTS (
              SELECT 1 FROM auth.users viewer
              WHERE viewer.id = p_viewer_id
                AND viewer.deleted_at IS NULL
                AND (viewer.banned_until IS NULL OR viewer.banned_until <= now())
                AND viewer.is_anonymous IS NOT TRUE
            )
          )
          AND (
            (post.user_id = p_viewer_id AND moderation.status IN ('pending','visible'))
            OR (
              moderation.status = 'visible'
              AND (
                post.visibility = 'public'
                OR (
                  post.visibility = 'circle'
                  AND EXISTS (
                    SELECT 1
                    FROM public.community_members membership
                    JOIN public.communities community ON community.id = membership.community_id
                    WHERE membership.community_id = post.community_id
                      AND membership.user_id = p_viewer_id
                      AND membership.membership_status = 'active'
                      AND community.is_active = true
                  )
                )
              )
            )
          )
          AND (
            post.user_id = p_viewer_id
            OR NOT EXISTS (
              SELECT 1 FROM public.user_blocks block_edge
              WHERE (block_edge.blocker_id = p_viewer_id AND block_edge.blocked_id = post.user_id)
                 OR (block_edge.blocker_id = post.user_id AND block_edge.blocked_id = p_viewer_id)
            )
          )
      )
    $can_view$;
    CREATE TABLE public.reactions(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_type text NOT NULL CHECK (target_type IN ('post','comment')),
      target_id text NOT NULL,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      reaction_type text NOT NULL CHECK (reaction_type IN ('upvote','downvote','repost')),
      tier text NOT NULL DEFAULT 'mouth' CONSTRAINT reactions_tier_check CHECK (tier IN ('mouth','lunch','house','life')),
      reaction_tier_source text NOT NULL DEFAULT 'legacy_default'
        CHECK (reaction_tier_source IN ('legacy_default','explicit_choice')),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(target_type,target_id,user_id,reaction_type)
    );
    INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}');
    INSERT INTO public.posts(id,user_id,visibility,community_id) VALUES
      ('post-1','${alice}','public',NULL),
      ('post-private','${alice}','private',NULL),
      ('post-circle','${alice}','circle','circle-1'),
      ('post-hidden','${alice}','public',NULL),
      ('post-pending','${alice}','public',NULL);
    INSERT INTO public.comments(id,post_id) VALUES ('comment-1','post-1');
    INSERT INTO public.communities(id,is_active) VALUES ('circle-1',true);
    INSERT INTO public.post_moderation_state(post_id,status) VALUES
      ('post-1','visible'),
      ('post-private','visible'),
      ('post-circle','visible'),
      ('post-hidden','hidden'),
      ('post-pending','pending');
    GRANT SELECT ON public.posts, public.comments TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.reactions TO service_role;
    CREATE FUNCTION public.toggle_weighted_reaction(uuid,text,text,text,text)
      RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public
      AS $$ SELECT '{}'::jsonb $$;
    GRANT EXECUTE ON FUNCTION public.toggle_weighted_reaction(uuid,text,text,text,text) TO service_role;
  `);
  await db.exec(await readFile(
    "supabase/migrations/0024_versioned_two_step_weighted_reactions.sql",
    "utf8",
  ));
  // Relax only the synthetic fixture after migration so malformed historical
  // rows can be injected and proven to fail closed. Production schema keeps
  // its NOT NULL and tier CHECK constraints.
  await db.exec("ALTER TABLE public.reactions DROP CONSTRAINT reactions_tier_check; ALTER TABLE public.reactions ALTER COLUMN tier DROP NOT NULL;");

  // Preserve a historical weighted-comment revision and receipt while the
  // forward migration makes all new weighted-comment targets invalid.
  await db.query(
    `INSERT INTO public.weighted_vote_revisions(user_id,target_type,target_id,revision)
     VALUES ($1,'comment','legacy-comment',3)`,
    [alice],
  );
  await db.query(
    `INSERT INTO public.weighted_vote_operations(
       user_id,operation_id,target_type,target_id,desired_direction,desired_tier,expected_revision,result_revision
     ) VALUES ($1,$2,'comment','legacy-comment','upvote','mouth',2,3)`,
    [alice,operation(900)],
  );
  await db.exec(await readFile(
    "supabase/migrations/20261215120000_post_only_authorized_weighted_votes_v1.sql",
    "utf8",
  ));
}, 30000);

beforeEach(async () => {
  await db.query("DELETE FROM public.weighted_vote_operations WHERE target_type='post'");
  await db.query("DELETE FROM public.weighted_vote_revisions WHERE target_type='post'");
  await db.query("DELETE FROM public.reactions");
});

afterAll(async () => {
  await db?.close();
});

async function setVote(
  targetType: "post" | "comment",
  targetId: string,
  direction: "upvote" | "downvote" | null,
  tier: "mouth" | "lunch" | "house" | "life" | null,
  revision: number,
  op: string,
  userId = alice,
) {
  return (await db.query<{ result: Record<string, unknown> }>(
    `SELECT public.set_weighted_reaction_two_step($1,$2,$3,$4,$5,$6,$7) AS result`,
    [userId, targetType, targetId, direction, tier, revision, op],
  )).rows[0].result;
}

async function state(targetType: "post" | "comment", targetId: string, userId = alice) {
  return (await db.query<{ result: Record<string, unknown> }>(
    "SELECT public.get_weighted_reaction_state($1,$2,$3) AS result",
    [userId, targetType, targetId],
  )).rows[0].result;
}

describe("versioned two-step weighted reactions (synthetic PGlite only)", () => {
  it("enforces remove-then-select for direction and tier changes on posts", async () => {
    expect(await state("post", "post-1")).toMatchObject({
      revision: 0,
      status: "ready",
      reaction: null,
    });
    expect(await setVote("post", "post-1", "upvote", "life", 0, operation(1))).toMatchObject({
      revision: 1, direction: "upvote", tier: "life", replayed: false,
    });

    await expect(setVote("post", "post-1", "downvote", "life", 1, operation(2)))
      .rejects.toMatchObject({ code: "23514" });
    await expect(setVote("post", "post-1", "upvote", "mouth", 1, operation(3)))
      .rejects.toMatchObject({ code: "23514" });
    expect(await state("post", "post-1")).toMatchObject({
      revision: 1,
      reaction: { direction: "upvote", tier: "life" },
    });

    expect(await setVote("post", "post-1", null, null, 1, operation(4))).toMatchObject({
      revision: 2, direction: null, tier: null,
    });
    expect(await setVote("post", "post-1", "downvote", "mouth", 2, operation(5))).toMatchObject({
      revision: 3, direction: "downvote", tier: "mouth",
    });
    expect(await state("post", "post-1")).toMatchObject({
      revision: 3,
      reaction: { direction: "downvote", tier: "mouth" },
    });
  });

  it("replays an old completed operation without overwriting a newer position", async () => {
    expect(await setVote("post", "post-1", "upvote", "house", 0, operation(10)))
      .toMatchObject({ revision: 1, replayed: false });
    expect(await setVote("post", "post-1", null, null, 1, operation(11)))
      .toMatchObject({ revision: 2 });
    expect(await setVote("post", "post-1", "downvote", "lunch", 2, operation(12)))
      .toMatchObject({ revision: 3 });

    expect(await setVote("post", "post-1", "upvote", "house", 0, operation(10)))
      .toMatchObject({ revision: 1, direction: "upvote", tier: "house", replayed: true });
    expect(await state("post", "post-1")).toMatchObject({
      revision: 3,
      reaction: { direction: "downvote", tier: "lunch" },
    });
  });

  it("rejects stale revisions and operation IDs reused with different intent", async () => {
    expect(await setVote("post", "post-1", "upvote", "house", 0, operation(20)))
      .toMatchObject({ revision: 1 });
    await expect(setVote("post", "post-1", null, null, 0, operation(21)))
      .rejects.toMatchObject({ code: "40001" });
    await expect(setVote("post", "post-1", "downvote", "house", 0, operation(20)))
      .rejects.toMatchObject({ code: "23505" });
    expect(await state("post", "post-1")).toMatchObject({
      revision: 1,
      reaction: { direction: "upvote", tier: "house" },
    });
  });

  it("preserves historic comment receipts but rejects every new weighted-comment path", async () => {
    expect((await db.query(
      "SELECT target_id,revision FROM public.weighted_vote_revisions WHERE target_type='comment' AND user_id=$1",
      [alice],
    )).rows).toEqual([{ target_id: "legacy-comment", revision: 3 }]);
    expect((await db.query(
      "SELECT target_id,operation_id FROM public.weighted_vote_operations WHERE target_type='comment' AND user_id=$1",
      [alice],
    )).rows).toEqual([{ target_id: "legacy-comment", operation_id: operation(900) }]);

    await expect(state("comment", "comment-1")).rejects.toMatchObject({ code: "22023" });
    await expect(setVote("comment", "comment-1", "upvote", "life", 0, operation(30)))
      .rejects.toMatchObject({ code: "22023" });

    await expect(db.query(
      "INSERT INTO public.weighted_vote_revisions(user_id,target_type,target_id) VALUES ($1,'comment','new-comment')",
      [alice],
    )).rejects.toMatchObject({ code: "23514" });
    await expect(db.query(
      `INSERT INTO public.weighted_vote_operations(
        user_id,operation_id,target_type,target_id,desired_direction,desired_tier,expected_revision,result_revision
      ) VALUES ($1,$2,'comment','new-comment','upvote','life',0,1)`,
      [alice,operation(901)],
    )).rejects.toMatchObject({ code: "23514" });
  });

  it("checks current audience, Circle membership, bilateral blocks and moderation at the SQL boundary", async () => {
    expect(await state("post","post-1",bob)).toMatchObject({ status:"ready" });
    await expect(state("post","post-private",bob)).rejects.toMatchObject({ code:"P0002" });
    await expect(setVote("post","post-private","upvote","life",0,operation(70),bob))
      .rejects.toMatchObject({ code:"P0002" });

    await expect(state("post","post-circle",bob)).rejects.toMatchObject({ code:"P0002" });
    await db.query(
      "INSERT INTO public.community_members(community_id,user_id,membership_status) VALUES ('circle-1',$1,'active')",
      [bob],
    );
    expect(await state("post","post-circle",bob)).toMatchObject({ status:"ready" });

    await db.query(
      "INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES ($1,$2)",
      [alice,bob],
    );
    await expect(state("post","post-1",bob)).rejects.toMatchObject({ code:"P0002" });
    await expect(setVote("post","post-1","upvote","house",0,operation(71),bob))
      .rejects.toMatchObject({ code:"P0002" });

    await expect(state("post","post-hidden",bob)).rejects.toMatchObject({ code:"P0002" });
    await expect(state("post","post-pending",bob)).rejects.toMatchObject({ code:"P0002" });
    expect(await state("post","post-pending",alice)).toMatchObject({ status:"ready" });
  });

  it("preserves reposts while weighted votes remain post-only", async () => {
    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'repost','mouth','legacy_default')",
      [alice],
    );
    expect(await setVote("post", "post-1", "upvote", "lunch", 0, operation(80)))
      .toMatchObject({ revision: 1, direction:"upvote" });
    expect(
      (await db.query(
        "SELECT reaction_type FROM public.reactions WHERE target_type='post' AND target_id='post-1' AND user_id=$1 ORDER BY reaction_type",
        [alice],
      )).rows,
    ).toEqual([{ reaction_type: "repost" }, { reaction_type: "upvote" }]);
  });

  it("does not infer an explicit confidence tier from legacy default rows", async () => {
    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'upvote','mouth','legacy_default')",
      [alice],
    );
    expect(await state("post", "post-1")).toMatchObject({ status: "needs_review", reaction: null });
    await expect(setVote("post", "post-1", null, null, 0, operation(40)))
      .rejects.toMatchObject({ code: "23514" });
    expect(
      (await db.query(
        "SELECT reaction_type,tier,reaction_tier_source FROM public.reactions WHERE user_id=$1 AND target_type='post'",
        [alice],
      )).rows,
    ).toEqual([{ reaction_type: "upvote", tier: "mouth", reaction_tier_source: "legacy_default" }]);
  });

  it("fails closed on explicit-choice rows with missing or unsupported tiers", async () => {
    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'upvote',NULL,'explicit_choice')",
      [alice],
    );
    expect(await state("post", "post-1")).toMatchObject({ status: "needs_review", reaction: null });
    await expect(setVote("post", "post-1", "upvote", "life", 0, operation(60)))
      .rejects.toMatchObject({ code: "23514" });
    await expect(setVote("post", "post-1", null, null, 0, operation(61)))
      .rejects.toMatchObject({ code: "23514" });

    await db.query("DELETE FROM public.reactions WHERE user_id=$1", [alice]);
    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'upvote','expert','explicit_choice')",
      [alice],
    );
    expect(await state("post", "post-1")).toMatchObject({ status: "needs_review", reaction: null });
    await expect(setVote("post", "post-1", "upvote", "life", 0, operation(62)))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("refuses ambiguous dual-vote rows and does not disclose other users", async () => {
    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'upvote','house','explicit_choice')",
      [alice],
    );
    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'downvote','mouth','explicit_choice')",
      [alice],
    );
    expect(await state("post", "post-1")).toMatchObject({ status: "needs_review", reaction: null });
    await expect(setVote("post", "post-1", null, null, 0, operation(50)))
      .rejects.toMatchObject({ code: "23514" });

    await db.query(
      "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type,tier,reaction_tier_source) VALUES ('post','post-1',$1,'upvote','life','explicit_choice')",
      [bob],
    );
    const body = await state("post", "post-1");
    expect(JSON.stringify(body)).not.toContain(bob);
    expect(JSON.stringify(body)).not.toContain("upvotes");
    expect(JSON.stringify(body)).not.toContain("downvotes");
    expect(JSON.stringify(body)).not.toContain("voters");
  });

  it("removes direct service-role writes and revokes the legacy one-step function", async () => {
    const privileges = await db.query(`
      SELECT
        has_table_privilege('anon','public.reactions','SELECT') AS anon_select,
        has_table_privilege('authenticated','public.reactions','SELECT') AS auth_select,
        has_table_privilege('service_role','public.reactions','SELECT') AS service_select,
        has_table_privilege('service_role','public.reactions','INSERT') AS service_insert,
        has_table_privilege('service_role','public.reactions','UPDATE') AS service_update,
        has_table_privilege('service_role','public.reactions','DELETE') AS service_delete,
        has_table_privilege('service_role','public.weighted_vote_revisions','SELECT') AS revision_table_select,
        has_table_privilege('service_role','public.weighted_vote_operations','SELECT') AS operation_table_select,
        has_function_privilege('authenticated','public.set_weighted_reaction_two_step(uuid,text,text,text,text,bigint,uuid)','EXECUTE') AS auth_execute,
        has_function_privilege('service_role','public.set_weighted_reaction_two_step(uuid,text,text,text,text,bigint,uuid)','EXECUTE') AS service_execute,
        has_function_privilege('service_role','public.toggle_weighted_reaction(uuid,text,text,text,text)','EXECUTE') AS legacy_execute
    `);
    expect(privileges.rows).toEqual([{
      anon_select: false,
      auth_select: false,
      service_select: true,
      service_insert: false,
      service_update: false,
      service_delete: false,
      revision_table_select: false,
      operation_table_select: false,
      auth_execute: false,
      service_execute: true,
      legacy_execute: false,
    }]);

    await db.exec("SET ROLE service_role");
    try {
      await expect(
        db.query(
          "INSERT INTO public.reactions(target_type,target_id,user_id,reaction_type) VALUES ('post','post-1',$1,'upvote')",
          [alice],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        db.query(
          "SELECT public.toggle_weighted_reaction($1,'post','post-1','downvote','life')",
          [alice],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});
