import assert from "node:assert/strict";
import { Pool, type PoolClient } from "pg";
import { readFile } from "node:fs/promises";

const connectionString = process.env.PG_TEST_URL;
if (!connectionString) throw new Error("PG_TEST_URL is required");

const pool = new Pool({
  connectionString,
  max: 24,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 5_000,
});

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const charlie = "00000000-0000-4000-8000-000000000003";
const publicPostIds = ["pg-tsrg-public-1", "pg-tsrg-public-2", "pg-tsrg-public-3"];
const privatePostId = "pg-tsrg-private";
const pendingPostId = "pg-tsrg-pending";
const circlePostId = "pg-tsrg-circle";
const circleId = "pg-tsrg-circle-1";

type Bucket = "top" | "rising" | "fairness" | "discovery";
type SnapshotItem = { position: number; post_id: string; bucket: Bucket };
type SnapshotPage = {
  snapshotId: string;
  expiresAt: string;
  items: Array<{ position: number; bucket: Bucket; id: string; userId: string }>;
  nextPosition: number;
  hasMore: boolean;
};

function sqlState(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

async function expectSqlState(work: () => Promise<unknown>, expected: string): Promise<void> {
  await assert.rejects(work, (error: unknown) => {
    assert.equal(sqlState(error), expected);
    return true;
  });
}

async function asRole<T>(
  role: "anon" | "authenticated" | "service_role",
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL ROLE ${role}`);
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

async function serviceValue<T>(sql: string, values: unknown[] = []): Promise<T> {
  return asRole("service_role", async (client) => {
    const result = await client.query<{ value: T }>(sql, values);
    return result.rows[0].value;
  });
}

function itemsFor(ids: string[], bucket: Bucket = "top"): SnapshotItem[] {
  return ids.map((post_id, position) => ({ position, post_id, bucket }));
}

async function createSnapshot(
  viewerId: string,
  requestId: string,
  items: SnapshotItem[],
): Promise<string> {
  return serviceValue<string>(
    `SELECT public.create_tsrg_feed_snapshot_v1(
      $1::uuid, $2::uuid, 'tsrg-test-v1', 'allocator-test-v1',
      12345::bigint, now() + interval '10 minutes', $3::jsonb
    ) AS value`,
    [viewerId, requestId, JSON.stringify(items)],
  );
}

async function readPage(
  viewerId: string,
  snapshotId: string,
  afterPosition = -1,
  limit = 20,
): Promise<SnapshotPage> {
  return serviceValue<SnapshotPage>(
    "SELECT public.read_tsrg_feed_snapshot_page_v1($1::uuid,$2::uuid,$3::integer,$4::integer) AS value",
    [viewerId, snapshotId, afterPosition, limit],
  );
}

async function candidateIds(viewerId: string): Promise<string[]> {
  return asRole("service_role", async (client) => {
    const result = await client.query<{ id: string }>(
      "SELECT id FROM public.get_tsrg_feed_candidates_v1($1::uuid,NULL,NULL,NULL,200)",
      [viewerId],
    );
    return result.rows.map((row) => row.id);
  });
}

async function requireEmptyDedicatedDatabase(): Promise<void> {
  const database = await pool.query<{ name: string; public_objects: number; auth_schema: boolean }>(`
    SELECT
      current_database() AS name,
      (SELECT count(*)::int FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')) AS public_objects,
      EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') AS auth_schema
  `);
  const state = database.rows[0];
  if (state.public_objects !== 0 || state.auth_schema) {
    throw new Error(
      "Refusing to run: PG_TEST_URL must point to a new, empty, dedicated PostgreSQL test database.",
    );
  }
  const roles = await pool.query<{ count: number }>(`
    SELECT count(*)::int AS count
    FROM pg_roles
    WHERE rolname IN ('anon','authenticated','service_role')
  `);
  if (roles.rows[0].count !== 0) {
    throw new Error("Refusing to run: Supabase test roles already exist in the target database.");
  }
}

async function setupDatabase(): Promise<void> {
  await requireEmptyDedicatedDatabase();

  await pool.query(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO PUBLIC;

    CREATE SCHEMA auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      deleted_at timestamptz,
      banned_until timestamptz,
      is_anonymous boolean NOT NULL DEFAULT false
    );

    CREATE TABLE public.topics (
      id text PRIMARY KEY,
      name text NOT NULL
    );

    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      display_name text NOT NULL,
      avatar_url text
    );

    CREATE TABLE public.communities (
      id text PRIMARY KEY,
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.community_members (
      community_id text NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      membership_status text NOT NULL DEFAULT 'active',
      PRIMARY KEY (community_id, user_id)
    );

    CREATE TABLE public.posts (
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      topic_id text NOT NULL REFERENCES public.topics(id),
      content text NOT NULL,
      tags text[] NOT NULL DEFAULT ARRAY[]::text[],
      post_type text NOT NULL DEFAULT 'post',
      event jsonb,
      media_urls text[] NOT NULL DEFAULT ARRAY[]::text[],
      brain_id text,
      repost_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      comment_count integer NOT NULL DEFAULT 0
    );
  `);

  await pool.query(
    "INSERT INTO auth.users(id) VALUES ($1),($2),($3)",
    [alice, bob, charlie],
  );
  await pool.query(
    "INSERT INTO public.profiles(id,display_name) VALUES ($1,'Alice'),($2,'Bob'),($3,'Charlie')",
    [alice, bob, charlie],
  );
  await pool.query("INSERT INTO public.topics(id,name) VALUES ('knowledge','Knowledge')");
  await pool.query("INSERT INTO public.communities(id,is_active) VALUES ($1,true)", [circleId]);
  await pool.query(
    "INSERT INTO public.community_members(community_id,user_id,membership_status) VALUES ($1,$2,'active')",
    [circleId, bob],
  );

  const rows = [
    ...publicPostIds.map((id) => ({ id, author: alice })),
    { id: privatePostId, author: alice },
    { id: pendingPostId, author: alice },
    { id: circlePostId, author: alice },
  ];
  for (const row of rows) {
    await pool.query(
      `INSERT INTO public.posts
        (id,user_id,topic_id,content,tags,post_type,media_urls,created_at)
       VALUES ($1,$2,'knowledge',$3,ARRAY['test'],'post',ARRAY[]::text[],now())`,
      [row.id, row.author, `Synthetic post ${row.id}`],
    );
  }

  // The audience migration is source-only and is applied only to this empty
  // disposable PostgreSQL database. Neither connected Supabase project is used.
  await pool.query(await readFile(
    "supabase/migrations/20261213170000_private_by_default_tsrg_snapshots_v1.sql",
    "utf8",
  ));
  await pool.query(await readFile(
    "supabase/migrations/20261213190100_tsrg_snapshot_retention_v1.sql",
    "utf8",
  ));
  await pool.query(await readFile(
    "supabase/migrations/20261214113300_post_moderation_decisions_v1.sql",
    "utf8",
  ));
  await pool.query(await readFile(
    "supabase/migrations/20261214124000_tsrg_snapshot_request_lookup_v1.sql",
    "utf8",
  ));

  // All fixtures except the pending-moderation case start visible.
  await pool.query(
    "UPDATE public.post_moderation_state SET status='visible' WHERE post_id <> $1",
    [pendingPostId],
  );

  await pool.query(
    "UPDATE public.posts SET visibility='public' WHERE id = ANY($1::text[])",
    [publicPostIds],
  );
  await pool.query(
    "UPDATE public.posts SET visibility='private' WHERE id=$1",
    [privatePostId],
  );
  await pool.query(
    "UPDATE public.posts SET visibility='circle', community_id=$2 WHERE id=$1",
    [circlePostId, circleId],
  );
}

async function testAudienceAndModerationFiltering(): Promise<void> {
  const bobCandidates = await candidateIds(bob);
  const aliceCandidates = await candidateIds(alice);

  assert.ok(publicPostIds.every((id) => bobCandidates.includes(id)));
  assert.ok(!bobCandidates.includes(privatePostId));
  assert.ok(!bobCandidates.includes(pendingPostId));
  assert.ok(bobCandidates.includes(circlePostId));

  assert.ok(aliceCandidates.includes(privatePostId));
  assert.ok(aliceCandidates.includes(pendingPostId));
  assert.ok(aliceCandidates.includes(circlePostId));

  const alicePendingSnapshot = await createSnapshot(
    alice,
    "10000000-0000-4000-8000-000000000001",
    itemsFor([pendingPostId]),
  );
  const pendingPage = await readPage(alice, alicePendingSnapshot);
  assert.deepEqual(pendingPage.items.map((item) => item.id), [pendingPostId]);

  await expectSqlState(
    () => createSnapshot(
      bob,
      "10000000-0000-4000-8000-000000000002",
      itemsFor([pendingPostId]),
    ),
    "42501",
  );
}

async function testConcurrentSnapshotCreateAndReplay(): Promise<void> {
  const requestId = "20000000-0000-4000-8000-000000000001";
  const items = itemsFor(publicPostIds.slice(0, 2));
  const results = await Promise.all(
    Array.from({ length: 24 }, () => createSnapshot(bob, requestId, items)),
  );

  assert.equal(new Set(results).size, 1, "concurrent retries must resolve to one snapshot");
  const snapshotId = results[0];
  const counts = await pool.query<{ snapshots: number; items: number }>(`
    SELECT
      (SELECT count(*)::int FROM public.tsrg_feed_snapshots WHERE id=$1) AS snapshots,
      (SELECT count(*)::int FROM public.tsrg_feed_snapshot_items WHERE snapshot_id=$1) AS items
  `, [snapshotId]);
  assert.equal(counts.rows[0].snapshots, 1);
  assert.equal(counts.rows[0].items, 2);

  const lookup = (viewerId: string, id: string) => serviceValue<string | null>(
    "SELECT public.find_tsrg_feed_snapshot_v1($1::uuid,$2::uuid) AS value",
    [viewerId, id],
  );
  assert.equal(await lookup(bob, requestId), snapshotId);
  assert.equal(await lookup(charlie, requestId), null);
  assert.equal(await lookup(bob, "20000000-0000-4000-8000-000000000099"), null);

  const [originalExpiry] = await pool.query<{ expires_at: Date }>(
    "SELECT expires_at FROM public.tsrg_feed_snapshots WHERE id=$1",
    [snapshotId],
  ).then((result) => result.rows);
  const replay = await createSnapshot(bob, requestId, items);
  assert.equal(replay, snapshotId);

  const replayExpiry = await pool.query<{ expires_at: Date }>(
    "SELECT expires_at FROM public.tsrg_feed_snapshots WHERE id=$1",
    [snapshotId],
  ).then((result) => result.rows[0].expires_at);
  assert.equal(replayExpiry.toISOString(), originalExpiry.expires_at.toISOString());

  const concurrentPages = await Promise.all(
    Array.from({ length: 20 }, () => readPage(bob, snapshotId, -1, 2)),
  );
  for (const page of concurrentPages) {
    assert.deepEqual(page.items.map((item) => item.id), publicPostIds.slice(0, 2));
    assert.equal(page.snapshotId, snapshotId);
    assert.equal(page.hasMore, false);
  }
}

async function testConflictingRequestIdempotency(): Promise<void> {
  const requestId = "20000000-0000-4000-8000-000000000002";
  const left = itemsFor([publicPostIds[0]]);
  const right = itemsFor([publicPostIds[1]]);
  const attempts = await Promise.allSettled([
    ...Array.from({ length: 12 }, () => createSnapshot(bob, requestId, left)),
    ...Array.from({ length: 12 }, () => createSnapshot(bob, requestId, right)),
  ]);

  const fulfilled = attempts.filter(
    (result): result is PromiseFulfilledResult<string> => result.status === "fulfilled",
  );
  const rejected = attempts.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  assert.ok(fulfilled.length > 0);
  assert.ok(rejected.length > 0);
  assert.ok(rejected.every((result) => sqlState(result.reason) === "23505"));
  assert.equal(new Set(fulfilled.map((result) => result.value)).size, 1);

  const stored = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM public.tsrg_feed_snapshots WHERE viewer_id=$1 AND request_id=$2",
    [bob, requestId],
  );
  assert.equal(stored.rows[0].count, 1);

  // The same request UUID is namespaced by viewer, so another user gets a
  // distinct snapshot instead of another user's ordering or identifier.
  const charlieSnapshot = await createSnapshot(
    charlie,
    requestId,
    itemsFor([publicPostIds[2]]),
  );
  assert.notEqual(charlieSnapshot, fulfilled[0].value);
}

async function testStablePaginationAndCrossViewerIsolation(): Promise<void> {
  const requestId = "20000000-0000-4000-8000-000000000003";
  const snapshotId = await createSnapshot(bob, requestId, itemsFor(publicPostIds));
  const first = await readPage(bob, snapshotId, -1, 2);
  assert.deepEqual(first.items.map((item) => item.id), publicPostIds.slice(0, 2));
  assert.equal(first.hasMore, true);

  const second = await readPage(bob, snapshotId, first.nextPosition, 2);
  assert.deepEqual(second.items.map((item) => item.id), publicPostIds.slice(2));
  assert.equal(second.hasMore, false);

  await expectSqlState(() => readPage(charlie, snapshotId), "P0002");
}

async function testCurrentAuthorizationOnEveryPage(): Promise<void> {
  // A bilateral block added after snapshot creation invalidates the row on read.
  const blockSnapshot = await createSnapshot(
    bob,
    "20000000-0000-4000-8000-000000000004",
    itemsFor([publicPostIds[0]]),
  );
  await pool.query(
    "INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES ($1,$2)",
    [bob, alice],
  );
  assert.deepEqual((await readPage(bob, blockSnapshot)).items, []);
  await pool.query("DELETE FROM public.user_blocks WHERE blocker_id=$1 AND blocked_id=$2", [bob, alice]);

  // Moderation status is rechecked after the ordering has been persisted.
  const moderationSnapshot = await createSnapshot(
    bob,
    "20000000-0000-4000-8000-000000000005",
    itemsFor([publicPostIds[1]]),
  );
  await pool.query(
    "UPDATE public.post_moderation_state SET status='hidden' WHERE post_id=$1",
    [publicPostIds[1]],
  );
  assert.deepEqual((await readPage(bob, moderationSnapshot)).items, []);
  await pool.query(
    "UPDATE public.post_moderation_state SET status='visible' WHERE post_id=$1",
    [publicPostIds[1]],
  );

  // Audience changes are also applied at read time; old snapshot membership
  // is not treated as a cached permission grant.
  const audienceSnapshot = await createSnapshot(
    bob,
    "20000000-0000-4000-8000-000000000006",
    itemsFor([publicPostIds[2]]),
  );
  await pool.query(
    "UPDATE public.posts SET visibility='private' WHERE id=$1",
    [publicPostIds[2]],
  );
  assert.deepEqual((await readPage(bob, audienceSnapshot)).items, []);
  await pool.query(
    "UPDATE public.posts SET visibility='public' WHERE id=$1",
    [publicPostIds[2]],
  );

  // Circle membership revocation also invalidates an existing snapshot item.
  const circleSnapshot = await createSnapshot(
    bob,
    "20000000-0000-4000-8000-000000000007",
    itemsFor([circlePostId]),
  );
  await pool.query(
    "DELETE FROM public.community_members WHERE community_id=$1 AND user_id=$2",
    [circleId, bob],
  );
  assert.deepEqual((await readPage(bob, circleSnapshot)).items, []);
}

async function testSnapshotCleanupConcurrency(): Promise<void> {
  // Disable only the disposable DB's opportunistic trigger while seeding
  // already-expired rows; the production function and trigger are unchanged.
  await pool.query(
    "ALTER TABLE public.tsrg_feed_snapshots DISABLE TRIGGER trg_cleanup_expired_tsrg_snapshots_v1",
  );
  const inserted = await pool.query<{ id: string }>(`
    INSERT INTO public.tsrg_feed_snapshots
      (viewer_id,request_id,request_hash,scorer_version,allocator_version,seed,created_at,expires_at)
    SELECT
      $1::uuid, gen_random_uuid(), md5(gen_random_uuid()::text),
      'cleanup-test-v1','cleanup-allocator-v1',g,
      now() - interval '2 days', now() - interval '1 day'
    FROM generate_series(1,6) g
    RETURNING id
  `, [bob]);

  await pool.query(
    `INSERT INTO public.tsrg_feed_snapshot_items(snapshot_id,position,post_id,bucket)
     SELECT expired.snapshot_id,0,$2,'top' FROM unnest($1::uuid[]) AS expired(snapshot_id)`,
    [inserted.rows.map((row) => row.id), publicPostIds[0]],
  );
  await pool.query(
    "ALTER TABLE public.tsrg_feed_snapshots ENABLE TRIGGER trg_cleanup_expired_tsrg_snapshots_v1",
  );

  const removed = await Promise.all(
    Array.from({ length: 4 }, () => serviceValue<number>(
      "SELECT public.cleanup_expired_tsrg_feed_snapshots_v1(2) AS value",
    )),
  );
  assert.equal(removed.reduce((sum, value) => sum + value, 0), 6);

  const leftovers = await pool.query<{ snapshots: number; items: number }>(`
    SELECT
      (SELECT count(*)::int FROM public.tsrg_feed_snapshots WHERE id=ANY($1::uuid[])) AS snapshots,
      (SELECT count(*)::int FROM public.tsrg_feed_snapshot_items WHERE snapshot_id=ANY($1::uuid[])) AS items
  `, [inserted.rows.map((row) => row.id)]);
  assert.equal(leftovers.rows[0].snapshots, 0);
  assert.equal(leftovers.rows[0].items, 0);
}

async function testModeratorDecisionAuditAndIdempotency(): Promise<void> {
  const requestId = "30000000-0000-4000-8000-000000000001";
  const decide = async (status: "visible" | "hidden" | "deleted", reason = "approved") =>
    serviceValue<Record<string, unknown>>(
      `SELECT public.decide_post_moderation_v1($1,$2,$3,$4,$5) AS value`,
      [pendingPostId, alice, status, reason, requestId],
    );

  const decisions = await Promise.all(
    Array.from({ length: 12 }, () => decide("visible")),
  );
  const originalWrites = decisions.filter((result) => result.replayed === false);
  const replays = decisions.filter((result) => result.replayed === true);
  assert.equal(originalWrites.length, 1, "exactly one concurrent request creates the decision");
  assert.equal(replays.length, 11, "all other concurrent requests replay the same decision");
  const first = originalWrites[0];
  assert.equal(first.post_id, pendingPostId);
  assert.equal(first.previous_status, "pending");
  assert.equal(first.status, "visible");
  assert.equal(first.reason_code, "approved");
  assert.ok(replays.every((result) => result.created_at === first.created_at));

  const state = await pool.query<{ status: string; decided_by: string; reason_code: string }>(
    "SELECT status,decided_by,reason_code FROM public.post_moderation_state WHERE post_id=$1",
    [pendingPostId],
  );
  assert.deepEqual(state.rows[0], {
    status: "visible",
    decided_by: alice,
    reason_code: "approved",
  });

  const audit = await pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM public.post_moderation_decisions WHERE post_id=$1 AND moderator_id=$2 AND request_id=$3",
    [pendingPostId, alice, requestId],
  );
  assert.equal(audit.rows[0].count, 1, "concurrent retries must append exactly one decision");

  await expectSqlState(() => decide("hidden"), "23505");
  await expectSqlState(() => serviceValue(
    "SELECT public.decide_post_moderation_v1($1,$2,$3,$4,$5) AS value",
    [privatePostId, alice, "pending", "approved", "30000000-0000-4000-8000-000000000002"],
  ), "22023");
  await expectSqlState(() => serviceValue(
    "SELECT public.decide_post_moderation_v1($1,$2,$3,$4,$5) AS value",
    ["missing-post", alice, "hidden", "spam", "30000000-0000-4000-8000-000000000003"],
  ), "P0002");
  await expectSqlState(() => serviceValue(
    "SELECT public.decide_post_moderation_v1($1,$2,$3,$4,$5) AS value",
    [privatePostId, "00000000-0000-4000-8000-000000000099", "hidden", "spam", "30000000-0000-4000-8000-000000000004"],
  ), "42501");

  const privileges = await pool.query<{
    anon_execute: boolean;
    authenticated_execute: boolean;
    anon_read: boolean;
    authenticated_read: boolean;
    service_role_direct_read: boolean;
    rls_enabled: boolean;
  }>(`
    SELECT
      has_function_privilege('anon','public.decide_post_moderation_v1(text,uuid,text,text,uuid)','EXECUTE') AS anon_execute,
      has_function_privilege('authenticated','public.decide_post_moderation_v1(text,uuid,text,text,uuid)','EXECUTE') AS authenticated_execute,
      has_table_privilege('anon','public.post_moderation_decisions','SELECT') AS anon_read,
      has_table_privilege('authenticated','public.post_moderation_decisions','SELECT') AS authenticated_read,
      has_table_privilege('service_role','public.post_moderation_decisions','SELECT') AS service_role_direct_read,
      (SELECT relrowsecurity FROM pg_class WHERE oid='public.post_moderation_decisions'::regclass) AS rls_enabled
  `);
  assert.deepEqual(privileges.rows[0], {
    anon_execute: false,
    authenticated_execute: false,
    anon_read: false,
    authenticated_read: false,
    service_role_direct_read: false,
    rls_enabled: true,
  });

  // Deleting an Auth account must not be blocked by audit history. Its actor
  // foreign key is anonymized while the moderator decision remains recorded.
  const erasureRequest = "30000000-0000-4000-8000-000000000005";
  await serviceValue(
    "SELECT public.decide_post_moderation_v1($1,$2,$3,$4,$5) AS value",
    [circlePostId, charlie, "hidden", "privacy", erasureRequest],
  );
  await pool.query("DELETE FROM auth.users WHERE id=$1", [charlie]);
  const erasedActor = await pool.query<{ actor_id: string | null; decisions: number }>(`
    SELECT
      (SELECT moderator_id FROM public.post_moderation_decisions WHERE post_id=$1 AND request_id=$2) AS actor_id,
      (SELECT count(*)::int FROM public.post_moderation_decisions WHERE post_id=$1 AND request_id=$2) AS decisions
  `, [circlePostId, erasureRequest]);
  assert.equal(erasedActor.rows[0].actor_id, null);
  assert.equal(erasedActor.rows[0].decisions, 1);
}

async function testLeastPrivilege(): Promise<void> {
  const privileges = await pool.query<{
    tables_rls: boolean;
    anon_table_select: boolean;
    authenticated_table_select: boolean;
    service_table_select: boolean;
    service_create_execute: boolean;
    anon_create_execute: boolean;
    auth_create_execute: boolean;
  }>(`
    SELECT
      (SELECT count(*)=6 FROM pg_class WHERE oid IN (
        'public.user_blocks'::regclass,
        'public.post_moderation_state'::regclass,
        'public.post_creation_receipts'::regclass,
        'public.tsrg_domain_evidence_events'::regclass,
        'public.tsrg_feed_snapshots'::regclass,
        'public.tsrg_feed_snapshot_items'::regclass
      ) AND relrowsecurity) AS tables_rls,
      has_table_privilege('anon','public.tsrg_feed_snapshots','SELECT') AS anon_table_select,
      has_table_privilege('authenticated','public.tsrg_feed_snapshots','SELECT') AS authenticated_table_select,
      has_table_privilege('service_role','public.tsrg_feed_snapshots','SELECT') AS service_table_select,
      has_function_privilege('service_role','public.create_tsrg_feed_snapshot_v1(uuid,uuid,text,text,bigint,timestamptz,jsonb)','EXECUTE') AS service_create_execute,
      has_function_privilege('anon','public.create_tsrg_feed_snapshot_v1(uuid,uuid,text,text,bigint,timestamptz,jsonb)','EXECUTE') AS anon_create_execute,
      has_function_privilege('authenticated','public.create_tsrg_feed_snapshot_v1(uuid,uuid,text,text,bigint,timestamptz,jsonb)','EXECUTE') AS auth_create_execute
  `);
  assert.deepEqual(privileges.rows[0], {
    tables_rls: true,
    anon_table_select: false,
    authenticated_table_select: false,
    service_table_select: true,
    service_create_execute: true,
    anon_create_execute: false,
    auth_create_execute: false,
  });
  const lookupPrivileges = await pool.query<{ service_execute: boolean; anon_execute: boolean; auth_execute: boolean }>(`
    SELECT
      has_function_privilege('service_role','public.find_tsrg_feed_snapshot_v1(uuid,uuid)','EXECUTE') AS service_execute,
      has_function_privilege('anon','public.find_tsrg_feed_snapshot_v1(uuid,uuid)','EXECUTE') AS anon_execute,
      has_function_privilege('authenticated','public.find_tsrg_feed_snapshot_v1(uuid,uuid)','EXECUTE') AS auth_execute
  `);
  assert.deepEqual(lookupPrivileges.rows[0], {
    service_execute: true,
    anon_execute: false,
    auth_execute: false,
  });

  await expectSqlState(
    () => asRole("anon", (client) => client.query("SELECT * FROM public.tsrg_feed_snapshots LIMIT 1")),
    "42501",
  );
}

async function main(): Promise<void> {
  try {
    await setupDatabase();
    await testAudienceAndModerationFiltering();
    await testConcurrentSnapshotCreateAndReplay();
    await testConflictingRequestIdempotency();
    await testStablePaginationAndCrossViewerIsolation();
    await testCurrentAuthorizationOnEveryPage();
    await testSnapshotCleanupConcurrency();
    await testModeratorDecisionAuditAndIdempotency();
    await testLeastPrivilege();
    process.stdout.write(
      "PASS: PostgreSQL 17 TSRG snapshots, moderator decisions/audit idempotency, pagination, authorization rechecks, cleanup concurrency and least-privilege grants.\n",
    );
  } finally {
    await pool.end();
  }
}

await main();
