import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile, readdir } from "node:fs/promises";
import {
  buildAuthorizedTsrgSnapshot,
  TSRG_MULTI_BUCKET_ALLOCATOR_VERSION,
  type AuthorizedCandidateRecord,
} from "./snapshot-candidate-pipeline";

const ALICE = "11111111-aaaa-4bbb-8ccc-111111111111";
const BOB = "22222222-aaaa-4bbb-8ccc-222222222222";
const BLOCKED_AUTHOR = "33333333-aaaa-4bbb-8ccc-333333333333";

let db: PGlite;

async function setupPrimaryRehearsalDb(): Promise<PGlite> {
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
    await instance.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
  }
  await instance.exec(await readFile("supabase/proposals/central_content_authorization_v1.sql", "utf8"));
  return instance;
}

beforeAll(async () => {
  db = await setupPrimaryRehearsalDb();
}, 60_000);

beforeEach(async () => {
  await db.exec(`
    SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
    TRUNCATE public.post_moderation_state,
             public.post_creation_receipts,
             public.user_blocks,
             public.posts,
             public.community_members,
             public.communities,
             public.topics,
             auth.users CASCADE;
    INSERT INTO auth.users (id, email) VALUES
      ('${ALICE}', 'alice@example.com'),
      ('${BOB}', 'bob@example.com'),
      ('${BLOCKED_AUTHOR}', 'blocked@example.com');
    INSERT INTO public.topics (id, name, description, category) VALUES
      ('topic-1', 'Systems', 'Systems engineering', 'engineering'),
      ('topic-2', 'Biology', 'Systems biology', 'science');
    INSERT INTO public.communities (id, name, created_by, privacy) VALUES
      ('circle-secret', 'Secret Circle', '${ALICE}', 'private');
    INSERT INTO public.community_members (community_id, user_id, role, membership_status) VALUES
      ('circle-secret', '${ALICE}', 'steward', 'active');
  `);
});

afterAll(async () => {
  await db?.close();
});

async function seedPost(
  id: string,
  authorId: string,
  visibility: "public" | "private" | "circle",
  communityId: string | null,
  status: "visible" | "pending" = "visible",
) {
  await db.query(
    `INSERT INTO public.posts (id, user_id, topic_id, content, post_type, visibility, community_id)
     VALUES ($1, $2, 'topic-1', $3, 'post', $4, $5)`,
    [id, authorId, `content for ${id}`, visibility, communityId],
  );
  await db.query(
    "UPDATE public.post_moderation_state SET status = $2 WHERE post_id = $1",
    [id, status],
  );
}

async function authorizePostFor(postId: string, viewerId: string): Promise<boolean> {
  const res = await db.query<{ decision: { authorized?: boolean } }>(
    "SELECT public.authorize_post_access_v1($1::text, $2::uuid) AS decision",
    [postId, viewerId],
  );
  return res.rows[0]?.decision?.authorized === true;
}

describe("W2 primary schema + central auth + multi-bucket TSRG rehearsal", () => {
  it("fails closed if an unverified candidate enters the TSRG pipeline", () => {
    expect(() =>
      buildAuthorizedTsrgSnapshot(
        BOB,
        [{
          id: "unverified-1",
          authorId: ALICE,
          topicId: "topic-1",
          qualityScore: 0.9,
          topScore: 0.9,
          risingScore: 0.8,
          fairnessScore: 0.8,
          fairnessQualified: true,
          discoveryScore: 0.8,
          discoveryQualified: true,
          authorizationChecked: false,
          authorizationAllowed: true,
        }],
        { windowSize: 10, seed: 7, minQuality: 0.2, maxPerAuthor: 3, maxPerTopic: 5 },
      ),
    ).toThrow(/Unverified TSRG candidate/);
  });

  it("rehearses 0035 primary reconciliation + central authorization before multi-bucket allocation", async () => {
    await db.query("INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES ($1, $2)", [BOB, BLOCKED_AUTHOR]);

    await seedPost("p-top", ALICE, "public", null, "visible");
    await seedPost("p-rising", ALICE, "public", null, "visible");
    await seedPost("p-fairness", ALICE, "public", null, "visible");
    await seedPost("p-discovery", ALICE, "public", null, "visible");
    await seedPost("p-private-denied", ALICE, "private", null, "visible");
    await seedPost("p-circle-denied", ALICE, "circle", "circle-secret", "visible");
    await seedPost("p-blocked-denied", BLOCKED_AUTHOR, "public", null, "visible");
    await seedPost("p-pending-denied", ALICE, "public", null, "pending");

    const specs: Array<{
      id: string;
      authorId: string;
      topicId: string;
      topScore: number;
      risingScore: number | null;
      fairnessScore: number | null;
      discoveryScore: number | null;
    }> = [
      { id: "p-top", authorId: ALICE, topicId: "topic-1", topScore: 0.98, risingScore: null, fairnessScore: null, discoveryScore: null },
      { id: "p-rising", authorId: ALICE, topicId: "topic-2", topScore: 0.4, risingScore: 0.97, fairnessScore: null, discoveryScore: null },
      { id: "p-fairness", authorId: ALICE, topicId: "topic-1", topScore: 0.35, risingScore: null, fairnessScore: 0.96, discoveryScore: null },
      { id: "p-discovery", authorId: ALICE, topicId: "topic-2", topScore: 0.3, risingScore: null, fairnessScore: null, discoveryScore: 0.95 },
      { id: "p-private-denied", authorId: ALICE, topicId: "topic-1", topScore: 1, risingScore: 1, fairnessScore: 1, discoveryScore: 1 },
      { id: "p-circle-denied", authorId: ALICE, topicId: "topic-1", topScore: 1, risingScore: 1, fairnessScore: 1, discoveryScore: 1 },
      { id: "p-blocked-denied", authorId: BLOCKED_AUTHOR, topicId: "topic-1", topScore: 1, risingScore: 1, fairnessScore: 1, discoveryScore: 1 },
      { id: "p-pending-denied", authorId: ALICE, topicId: "topic-1", topScore: 1, risingScore: 1, fairnessScore: 1, discoveryScore: 1 },
    ];

    const records: AuthorizedCandidateRecord[] = await Promise.all(
      specs.map(async (item) => ({
        id: item.id,
        authorId: item.authorId,
        topicId: item.topicId,
        qualityScore: 0.9,
        topScore: item.topScore,
        risingScore: item.risingScore,
        fairnessScore: item.fairnessScore,
        fairnessQualified: item.fairnessScore !== null,
        discoveryScore: item.discoveryScore,
        discoveryQualified: item.discoveryScore !== null,
        authorizationChecked: true,
        authorizationAllowed: await authorizePostFor(item.id, BOB),
      })),
    );

    const snapshot = buildAuthorizedTsrgSnapshot(BOB, records, {
      windowSize: 20,
      seed: 42,
      minQuality: 0.2,
      maxPerAuthor: 5,
      maxPerTopic: 5,
    });

    expect(snapshot.allocatorVersion).toBe(TSRG_MULTI_BUCKET_ALLOCATOR_VERSION);
    expect(snapshot.authorizedCandidateIds.sort()).toEqual(["p-discovery", "p-fairness", "p-rising", "p-top"]);
    expect(snapshot.bucketCounts).toEqual({
      top: 1,
      rising: 1,
      fairness: 1,
      discovery: 1,
    });
  }, 30_000);
});
