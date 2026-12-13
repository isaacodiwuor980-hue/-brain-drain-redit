import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile, readdir } from "node:fs/promises";

// Local substitute for Supabase's auth schema; pgvector is absent here, so this
// exercises only the explicitly supported non-semantic path, not real Supabase.
async function freshDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY, email text UNIQUE, raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb, raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb, deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean NOT NULL DEFAULT false);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$ SELECT NULL::uuid $fn$;`);
  // Local stand-ins for the Supabase Storage objects referenced by migration 0019.
  await db.exec(`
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
  return db;
}
async function migrations() {
  const names = (await readdir("supabase/migrations")).filter(n => /^\d+.*\.sql$/.test(n)).sort();
  return Promise.all(names.map(async name => ({ name, sql: await readFile(`supabase/migrations/${name}`, "utf8") })));
}
describe("complete local migration chain (no vector)", () => {
  it("uses unique, increasing migration version prefixes", async () => {
    const names = (await readdir("supabase/migrations")).filter(n => /^\d+.*\.sql$/.test(n)).sort();
    const versions = names.map((name) => {
      const version = /^(\d+)_/.exec(name)?.[1];
      if (!version) throw new Error(`Migration filename has no numeric version prefix: ${name}`);
      return Number(version);
    });
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
  });
  it("applies each migration in order on a fresh database", async () => {
    const db = await freshDb();
    try {
      const orderedMigrations = await migrations();
      const legacyOwner = "11111111-aaaa-4bbb-8ccc-111111111111";
      let seededLegacyPost = false;
      for (const { name, sql } of orderedMigrations) {
        if (name.includes("private_by_default_tsrg_snapshots_v1")) {
          await db.query("INSERT INTO auth.users(id, email) VALUES ($1, $2)", [legacyOwner, "legacy-private@example.test"]);
          await db.query(
            "INSERT INTO public.posts(id, user_id, topic_id, content) VALUES ('legacy-private-check', $1, 'general', 'must not be published')",
            [legacyOwner],
          );
          seededLegacyPost = true;
        }
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed`, { cause: e }); }
      }
      expect(seededLegacyPost).toBe(true);
      expect((await db.query("SELECT visibility FROM public.posts WHERE id='legacy-private-check'")).rows).toEqual([{ visibility: "private" }]);
      await db.query(
        "INSERT INTO public.posts(id, user_id, topic_id, content) VALUES ('new-private-check', $1, 'general', 'default must be private')",
        [legacyOwner],
      );
      expect((await db.query("SELECT visibility FROM public.posts WHERE id='new-private-check'")).rows).toEqual([{ visibility: "private" }]);
      expect((await db.query(
        "SELECT relrowsecurity FROM pg_class WHERE oid IN ('public.user_blocks'::regclass, 'public.tsrg_feed_snapshots'::regclass, 'public.tsrg_feed_snapshot_items'::regclass, 'public.post_moderation_state'::regclass, 'public.tsrg_domain_evidence_events'::regclass, 'public.post_creation_receipts'::regclass) ORDER BY relname",
      )).rows).toEqual([{ relrowsecurity: true }, { relrowsecurity: true }, { relrowsecurity: true }, { relrowsecurity: true }, { relrowsecurity: true }, { relrowsecurity: true }]);
      expect((await db.query(
        "SELECT has_table_privilege('anon', 'public.tsrg_feed_snapshots', 'SELECT') AS anon_can_read, has_table_privilege('authenticated', 'public.tsrg_feed_snapshots', 'SELECT') AS authenticated_can_read",
      )).rows).toEqual([{ anon_can_read: false, authenticated_can_read: false }]);
      expect((await db.query(
        "SELECT has_function_privilege('anon', 'public.get_tsrg_feed_candidates_v1(uuid,text,timestamp with time zone,text,integer)', 'EXECUTE') AS anon_can_execute, has_function_privilege('service_role', 'public.get_tsrg_feed_candidates_v1(uuid,text,timestamp with time zone,text,integer)', 'EXECUTE') AS service_can_execute",
      )).rows).toEqual([{ anon_can_execute: false, service_can_execute: true }]);

      const secondUser = "22222222-aaaa-4bbb-8ccc-222222222222";
      await db.query("INSERT INTO auth.users(id, email) VALUES ($1, $2)", [secondUser, "candidate-viewer@example.test"]);
      const candidateIds = async (viewer: string | null) => (await db.query(
        "SELECT id FROM public.get_tsrg_feed_candidates_v1($1::uuid, NULL::text, NULL::timestamptz, NULL::text, 200) ORDER BY id",
        [viewer],
      )).rows.map(row => row.id);

      const createPostRpc = (
        id: string,
        visibility: string,
        communityId: string | null,
        fingerprint: string,
      ) => db.query(
        "SELECT public.create_post_with_audience_idempotent_v1($1::text,$2::uuid,$3::text,$4::text,$5::text[],$6::text,$7::jsonb,$8::text,$9::text,$10::text) AS saved",
        [id, legacyOwner, "general", `created via ${visibility}`, [], "post", null, visibility, communityId, fingerprint],
      );

      const privateRpc = await createPostRpc("private-rpc-check", "private", null, "a".repeat(64));
      expect(privateRpc.rows[0].saved).toMatchObject({ visibility: "private", community_id: null, replayed: false });
      expect((await db.query("SELECT status FROM public.post_moderation_state WHERE post_id='private-rpc-check'")).rows).toEqual([{ status: "pending" }]);
      const privateReplay = await createPostRpc("private-rpc-check", "private", null, "a".repeat(64));
      expect(privateReplay.rows[0].saved.replayed).toBe(true);
      await expect(createPostRpc("private-rpc-check", "public", null, "b".repeat(64))).rejects.toThrow();

      const publicRpc = await createPostRpc("public-rpc-check", "public", null, "b".repeat(64));
      expect(publicRpc.rows[0].saved).toMatchObject({ visibility: "public", community_id: null, replayed: false });
      expect((await db.query("SELECT status FROM public.post_moderation_state WHERE post_id='public-rpc-check'")).rows).toEqual([{ status: "pending" }]);

      await db.query("INSERT INTO public.communities(id, name) VALUES ('circle-check', 'Circle Check')");
      await expect(createPostRpc("circle-rpc-check", "circle", "circle-check", "c".repeat(64))).rejects.toThrow();

      await db.query(
        `INSERT INTO public.tsrg_domain_evidence_events(
          user_id, domain_key, event_type, source_id, source_version, evidence_digest,
          verification_method, prediction_probability, resolved_outcome, resolved_at, idempotency_key
        )
        SELECT $1, 'math', 'prediction_resolved', 'prediction-' || n::text, 'rubric-v1',
          repeat('a', 64), 'external_outcome', 0.9, 1, now(), gen_random_uuid()
        FROM generate_series(1, 20) AS n`,
        [secondUser],
      );
      await db.query(
        `INSERT INTO public.tsrg_domain_evidence_events(
          user_id, domain_key, event_type, source_id, source_version, evidence_digest,
          verification_method, prediction_probability, resolved_outcome, resolved_at, idempotency_key
        )
        VALUES ($1, 'physics', 'prediction_resolved', 'physics-prediction-1', 'rubric-v1',
          repeat('b', 64), 'external_outcome', 0.99, 1, now(), gen_random_uuid())`,
        [secondUser],
      );
      await db.query(
        `INSERT INTO public.tsrg_domain_evidence_events(
          user_id, domain_key, event_type, source_id, source_version, evidence_digest,
          verification_method, verified_by, rubric_version, outcome_value, idempotency_key
        )
        VALUES ($1, 'math', 'task_solution_verified', 'solution-1', 'rubric-v2',
          repeat('c', 64), 'human_adjudication', $2, 'math-rubric-v2', 0.95,
          '55555555-aaaa-4bbb-8ccc-555555555555')`,
        [secondUser, legacyOwner],
      );
      await db.query(
        `INSERT INTO public.tsrg_domain_evidence_events(
          user_id, domain_key, event_type, source_id, source_version, evidence_digest,
          verification_method, verified_by, resolution, idempotency_key
        )
        VALUES
          ($1, 'math', 'claim_resolution', 'claim-verified', 'claim-v1', repeat('d',64), 'human_adjudication', $2, 'verified', gen_random_uuid()),
          ($1, 'math', 'claim_resolution', 'claim-contested', 'claim-v1', repeat('e',64), 'human_adjudication', $2, 'contested_unresolved', gen_random_uuid()),
          ($1, 'math', 'claim_resolution', 'claim-debunked', 'claim-v1', repeat('f',64), 'human_adjudication', $2, 'debunked', gen_random_uuid()),
          ($1, 'math', 'claim_resolution', 'claim-incorrect-honest', 'claim-v1', repeat('0',64), 'human_adjudication', $2, 'incorrect_honest', gen_random_uuid()),
          ($1, 'math', 'correction_accepted', 'correction-1', 'correction-v1', repeat('1',64), 'artifact_verified', NULL, NULL, gen_random_uuid())`,
        [secondUser, legacyOwner],
      );
      const mathSummary = (await db.query(
        "SELECT resolved_prediction_count, calibrated_brier_score::float8 AS calibrated_brier_score, verified_solution_count, verified_claim_count, debunked_claim_count, contested_claim_count, incorrect_honest_claim_count, accepted_correction_count FROM private.tsrg_domain_expertise_v1 WHERE user_id=$1 AND domain_key='math'",
        [secondUser],
      )).rows[0];
      expect(mathSummary).toEqual({
        resolved_prediction_count: 20,
        calibrated_brier_score: 0.01,
        verified_solution_count: 1,
        verified_claim_count: 1,
        debunked_claim_count: 1,
        contested_claim_count: 1,
        incorrect_honest_claim_count: 1,
        accepted_correction_count: 1,
      });
      const physicsSummary = (await db.query(
        "SELECT resolved_prediction_count, calibrated_brier_score FROM private.tsrg_domain_expertise_v1 WHERE user_id=$1 AND domain_key='physics'",
        [secondUser],
      )).rows[0];
      expect(physicsSummary).toEqual({ resolved_prediction_count: 1, calibrated_brier_score: null });
      expect((await db.query(
        "SELECT has_table_privilege('service_role', 'public.tsrg_domain_evidence_events', 'UPDATE') AS service_can_update, has_table_privilege('service_role', 'public.tsrg_domain_evidence_events', 'DELETE') AS service_can_delete, has_table_privilege('service_role', 'public.tsrg_domain_evidence_events', 'TRUNCATE') AS service_can_truncate, has_table_privilege('anon', 'public.tsrg_domain_evidence_events', 'SELECT') AS anon_can_read",
      )).rows).toEqual([{ service_can_update: false, service_can_delete: false, service_can_truncate: false, anon_can_read: false }]);
      await expect(db.query(
        `INSERT INTO public.tsrg_domain_evidence_events(
          user_id, domain_key, event_type, source_id, source_version, evidence_digest,
          verification_method, verified_by, rubric_version, outcome_value, idempotency_key
        )
        VALUES ($1, 'math', 'task_solution_verified', 'duplicate-solution', 'rubric-v2',
          repeat('c', 64), 'human_adjudication', $2, 'math-rubric-v2', 0.95,
          '55555555-aaaa-4bbb-8ccc-555555555555')`,
        [secondUser, legacyOwner],
      )).rejects.toThrow();
      await expect(db.query(
        `INSERT INTO public.tsrg_domain_evidence_events(
          user_id, domain_key, event_type, source_id, source_version, evidence_digest,
          verification_method, prediction_probability, resolved_outcome, resolved_at, idempotency_key
        )
        VALUES ($1, 'math', 'prediction_resolved', 'prediction-1', 'rubric-v1',
          repeat('a', 64), 'external_outcome', 0.9, 1, now(),
          '66666666-aaaa-4bbb-8ccc-666666666666')`,
        [secondUser],
      )).rejects.toThrow();

      await db.query(
        "INSERT INTO public.posts(id, user_id, topic_id, content, visibility) VALUES ('public-visible-check', $1, 'general', 'public after moderation', 'public')",
        [legacyOwner],
      );
      expect((await db.query("SELECT status FROM public.post_moderation_state WHERE post_id='public-visible-check'")).rows).toEqual([{ status: "pending" }]);
      expect(await candidateIds(null)).not.toContain("public-visible-check");
      expect(await candidateIds(legacyOwner)).toContain("public-visible-check");
      await db.query("UPDATE public.post_moderation_state SET status='visible' WHERE post_id='public-visible-check'");

      await db.query(
        "INSERT INTO public.posts(id, user_id, topic_id, content, visibility) VALUES ('public-visible-2-check', $1, 'general', 'second public item', 'public')",
        [legacyOwner],
      );
      await db.query("UPDATE public.post_moderation_state SET status='visible' WHERE post_id='public-visible-2-check'");

      expect(await candidateIds(null)).toEqual(["public-visible-2-check", "public-visible-check"]);
      expect(await candidateIds(secondUser)).toEqual(["public-visible-2-check", "public-visible-check"]);

      const requestId = "33333333-aaaa-4bbb-8ccc-333333333333";
      const snapshotItems = JSON.stringify([
        { position: 0, post_id: "public-visible-2-check", bucket: "top" },
        { position: 1, post_id: "public-visible-check", bucket: "top" },
      ]);
      const createSnapshot = () => db.query(
        "SELECT public.create_tsrg_feed_snapshot_v1($1::uuid, $2::uuid, 'scorer-v1', 'allocator-v1', 7, now() + interval '10 minutes', $3::jsonb) AS id",
        [secondUser, requestId, snapshotItems],
      );
      const createdSnapshot = await createSnapshot();
      const snapshotId = createdSnapshot.rows[0].id as string;
      expect((await createSnapshot()).rows[0].id).toBe(snapshotId);
      await expect(db.query(
        "SELECT public.create_tsrg_feed_snapshot_v1($1::uuid, $2::uuid, 'scorer-v1', 'allocator-v1', 7, now() + interval '10 minutes', '[]'::jsonb)",
        [secondUser, requestId],
      )).rejects.toThrow();

      const readSnapshot = (viewer: string, after = -1, limit = 20) => db.query(
        "SELECT public.read_tsrg_feed_snapshot_page_v1($1::uuid, $2::uuid, $3, $4) AS page",
        [viewer, snapshotId, after, limit],
      );
      const firstPage = (await readSnapshot(secondUser, -1, 1)).rows[0].page as {
        items: Array<{ id: string; position: number; bucket: string }>;
        nextPosition: number;
        hasMore: boolean;
      };
      expect(firstPage.items).toMatchObject([{ position: 0, bucket: "top", id: "public-visible-2-check" }]);
      expect(firstPage.nextPosition).toBe(0);
      expect(firstPage.hasMore).toBe(true);
      const secondPage = (await readSnapshot(secondUser, firstPage.nextPosition, 1)).rows[0].page as {
        items: Array<{ id: string; position: number; bucket: string }>;
        nextPosition: number;
        hasMore: boolean;
      };
      expect(secondPage.items).toMatchObject([{ position: 1, bucket: "top", id: "public-visible-check" }]);
      expect(secondPage.nextPosition).toBe(1);
      expect(secondPage.hasMore).toBe(false);
      await expect(readSnapshot(legacyOwner)).rejects.toThrow();

      expect((await db.query(
        "SELECT has_function_privilege('anon', 'public.cleanup_expired_tsrg_feed_snapshots_v1(integer)', 'EXECUTE') AS anon_can_cleanup, has_function_privilege('service_role', 'public.cleanup_expired_tsrg_feed_snapshots_v1(integer)', 'EXECUTE') AS service_can_cleanup",
      )).rows).toEqual([{ anon_can_cleanup: false, service_can_cleanup: true }]);

      const expiredSnapshotId = "88888888-aaaa-4bbb-8ccc-888888888888";
      await db.query(
        `INSERT INTO public.tsrg_feed_snapshots(
          id, viewer_id, request_id, request_hash, scorer_version, allocator_version, seed, created_at, expires_at
        ) VALUES ($1, $2, '88888888-bbbb-4ccc-8ddd-888888888888', md5('expired-trigger'),
          'scorer-v1', 'allocator-v1', 1, now() - interval '2 hours', now() - interval '1 hour')`,
        [expiredSnapshotId, secondUser],
      );
      expect((await db.query("SELECT id FROM public.tsrg_feed_snapshots WHERE id=$1", [expiredSnapshotId])).rows).toEqual([]);

      const cascadeSnapshotId = "99999999-aaaa-4bbb-8ccc-999999999999";
      await db.query(
        `INSERT INTO public.tsrg_feed_snapshots(
          id, viewer_id, request_id, request_hash, scorer_version, allocator_version, seed, created_at, expires_at
        ) VALUES ($1, $2, '99999999-bbbb-4ccc-8ddd-999999999999', md5('expired-cascade'),
          'scorer-v1', 'allocator-v1', 1, now() - interval '2 hours', now() + interval '10 minutes')`,
        [cascadeSnapshotId, secondUser],
      );
      await db.query(
        "INSERT INTO public.tsrg_feed_snapshot_items(snapshot_id, position, post_id, bucket) VALUES ($1, 0, 'public-visible-check', 'top')",
        [cascadeSnapshotId],
      );
      await db.query(
        "UPDATE public.tsrg_feed_snapshots SET expires_at=now() - interval '1 hour' WHERE id=$1",
        [cascadeSnapshotId],
      );
      const cleaned = await db.query("SELECT public.cleanup_expired_tsrg_feed_snapshots_v1(10) AS deleted");
      expect(Number(cleaned.rows[0].deleted)).toBe(1);
      expect((await db.query("SELECT snapshot_id FROM public.tsrg_feed_snapshot_items WHERE snapshot_id=$1", [cascadeSnapshotId])).rows).toEqual([]);
      await expect(db.query("SELECT public.cleanup_expired_tsrg_feed_snapshots_v1(0)")).rejects.toThrow();
      await expect(db.query("SELECT public.cleanup_expired_tsrg_feed_snapshots_v1(5001)")).rejects.toThrow();

      // Existing private draft remains visible to its owner, never to another account.
      expect(await candidateIds(legacyOwner)).toContain("legacy-private-check");
      expect(await candidateIds(secondUser)).not.toContain("legacy-private-check");

      await db.query("INSERT INTO public.user_blocks(blocker_id, blocked_id) VALUES ($1, $2)", [legacyOwner, secondUser]);
      expect(await candidateIds(secondUser)).toEqual([]);
      const revokedPage = (await readSnapshot(secondUser)).rows[0].page as {
        items: unknown[];
        nextPosition: number;
        hasMore: boolean;
      };
      expect(revokedPage.items).toEqual([]);
      expect(revokedPage.nextPosition).toBe(1);
      expect(revokedPage.hasMore).toBe(false);
      await db.query("DELETE FROM public.user_blocks WHERE blocker_id=$1 AND blocked_id=$2", [legacyOwner, secondUser]);
      await db.query("INSERT INTO public.user_blocks(blocker_id, blocked_id) VALUES ($1, $2)", [secondUser, legacyOwner]);
      expect(await candidateIds(secondUser)).toEqual([]);
      await db.query("DELETE FROM public.user_blocks WHERE blocker_id=$1 AND blocked_id=$2", [secondUser, legacyOwner]);

      await db.query("INSERT INTO public.community_members(community_id, user_id) VALUES ('circle-check', $1)", [legacyOwner]);
      const circleRpc = await createPostRpc("circle-rpc-check", "circle", "circle-check", "c".repeat(64));
      expect(circleRpc.rows[0].saved).toMatchObject({ visibility: "circle", community_id: "circle-check", replayed: false });
      await db.query("UPDATE public.post_moderation_state SET status='visible' WHERE post_id='circle-rpc-check'");
      await db.query("INSERT INTO public.community_members(community_id, user_id) VALUES ('circle-check', $1)", [secondUser]);
      await db.query(
        "INSERT INTO public.posts(id, user_id, topic_id, content, visibility, community_id) VALUES ('circle-visible-check', $1, 'general', 'circle only', 'circle', 'circle-check')",
        [legacyOwner],
      );
      await db.query("UPDATE public.post_moderation_state SET status='visible' WHERE post_id='circle-visible-check'");
      expect(await candidateIds(secondUser)).toContain("circle-visible-check");
      expect(await candidateIds(null)).not.toContain("circle-visible-check");
      await db.query("DELETE FROM public.community_members WHERE community_id='circle-check' AND user_id=$1", [secondUser]);
      expect(await candidateIds(secondUser)).not.toContain("circle-visible-check");

      await db.query(
        "INSERT INTO public.posts(id, user_id, topic_id, content, visibility) VALUES ('hidden-post-check', $1, 'general', 'hidden', 'public')",
        [legacyOwner],
      );
      await db.query("UPDATE public.post_moderation_state SET status='hidden' WHERE post_id='hidden-post-check'");
      expect(await candidateIds(null)).not.toContain("hidden-post-check");

      await db.query("UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id=$1", [legacyOwner]);
      expect(await candidateIds(secondUser)).toEqual([]);
      await db.query("UPDATE auth.users SET banned_until = NULL WHERE id=$1", [legacyOwner]);

      await db.query("UPDATE auth.users SET deleted_at = now() WHERE id=$1", [legacyOwner]);
      expect(await candidateIds(secondUser)).toEqual([]);
      await db.query("UPDATE auth.users SET deleted_at = NULL WHERE id=$1", [legacyOwner]);
      expect((await db.query("SELECT to_regclass('public.tiered_post_votes') AS votes")).rows).toEqual([{ votes: "tiered_post_votes" }]);
      expect((await db.query("SELECT id, name FROM public.topics WHERE id = 'general'")).rows).toEqual([
        { id: "general", name: "General" },
      ]);
      expect((await db.query(`
        SELECT EXISTS (
          SELECT 1
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = 'public' AND t.relname = 'posts'
            AND c.contype = 'f'
            AND pg_get_constraintdef(c.oid) LIKE '%topic_id%'
        ) AS has_topic_foreign_key
      `)).rows).toEqual([{ has_topic_foreign_key: true }]);
      expect((await db.query(
        "SELECT id, name, public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id='profile-media'",
      )).rows).toEqual([{
        id: "profile-media",
        name: "profile-media",
        public: true,
        file_size_limit: 2097152,
        allowed_mime_types: ["image/jpeg", "image/png", "image/webp"],
      }]);
      const ownerId = "11111111-2222-4333-8444-555555555555";
      const validObjectPath = `${ownerId}/01234567-89ab-cdef-0123-456789abcdef.png`;
      await db.query(
        "INSERT INTO public.story_media_upload_registry(owner_id, object_path) VALUES ($1, $2)",
        [ownerId, validObjectPath],
      );
      await expect(db.query(
        "INSERT INTO public.story_media_upload_registry(owner_id, object_path) VALUES ($1, $2)",
        [ownerId, `${ownerId}/01234567-89ab-cdef-0123-456789abcdef.exe`],
      )).rejects.toThrow();
    } finally { await db.close(); }
  }, 60000);
  it("publishes a Story and consumes its registered uploads atomically, with safe idempotent replay", async () => {
    const db = await freshDb();
    try {
      for (const { name, sql } of await migrations()) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed`, { cause: e }); }
      }

      const ownerId = "22222222-3333-4444-8555-666666666666";
      const storyId = "story-atomic-publish-1";
      const objectPath = `${ownerId}/01234567-89ab-cdef-0123-456789abcdef.png`;
      const attachment = {
        id: "01234567-89ab-cdef-0123-456789abcdef",
        kind: "image",
        url: objectPath,
        name: "photo.png",
        mimeType: "image/png",
        sizeBytes: 1024,
      };
      await db.query(
        "INSERT INTO auth.users(id, email, raw_app_meta_data, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb, '{}'::jsonb)",
        [ownerId, "story-publisher@example.test"],
      );
      await db.query(
        "INSERT INTO public.story_media_upload_registry(owner_id, object_path) VALUES ($1, $2)",
        [ownerId, objectPath],
      );

      const args = [storyId, ownerId, "Test Member", null, "media", "", JSON.stringify([attachment]), null];
      const publish = () => db.query(
        "SELECT public.create_shared_story_with_registered_uploads_v1($1, $2, $3, $4, $5, $6, $7::jsonb, $8) AS result",
        args,
      );
      const first = await publish();
      expect(first.rows[0].result).toMatchObject({ id: storyId, user_id: ownerId, replayed: false });
      expect((await db.query(
        "SELECT count(*)::int AS count FROM public.story_media_upload_registry WHERE owner_id = $1",
        [ownerId],
      )).rows).toEqual([{ count: 0 }]);

      const replay = await publish();
      expect(replay.rows[0].result).toMatchObject({ id: storyId, user_id: ownerId, replayed: true });
      const stored = await db.query(
        "SELECT attachments->0->>'url' AS media_path FROM public.stories WHERE id = $1",
        [storyId],
      );
      expect(stored.rows).toEqual([{ media_path: objectPath }]);

      const orphanSweep = await db.query(
        "SELECT public.enqueue_orphan_story_media_cleanup_v1(now() + interval '1 day', 300, 100) AS result",
      );
      expect(orphanSweep.rows[0].result).toMatchObject({
        queuedMedia: 0,
        attachedUploadsCleared: 0,
        hasMore: false,
      });
      expect((await db.query(
        "SELECT count(*)::int AS count FROM public.story_media_cleanup_jobs WHERE object_path = $1",
        [objectPath],
      )).rows).toEqual([{ count: 0 }]);
    } finally { await db.close(); }
  }, 60000);

  it("refuses Story publication after the orphan sweeper has already claimed its upload", async () => {
    const db = await freshDb();
    try {
      for (const { name, sql } of await migrations()) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed`, { cause: e }); }
      }

      const ownerId = "33333333-4444-4555-8666-777777777777";
      const storyId = "story-orphaned-upload-1";
      const objectPath = `${ownerId}/11234567-89ab-cdef-0123-456789abcdef.png`;
      const attachment = {
        id: "11234567-89ab-cdef-0123-456789abcdef",
        kind: "image",
        url: objectPath,
        name: "photo.png",
        mimeType: "image/png",
        sizeBytes: 1024,
      };
      await db.query(
        "INSERT INTO auth.users(id, email, raw_app_meta_data, raw_user_meta_data) VALUES ($1, $2, '{}'::jsonb, '{}'::jsonb)",
        [ownerId, "story-orphan@example.test"],
      );
      await db.query(
        "INSERT INTO public.story_media_upload_registry(owner_id, object_path) VALUES ($1, $2)",
        [ownerId, objectPath],
      );

      const sweep = await db.query(
        "SELECT public.enqueue_orphan_story_media_cleanup_v1(now() + interval '1 day', 300, 100) AS result",
      );
      expect(sweep.rows[0].result).toMatchObject({ queuedMedia: 1, hasMore: false });

      await expect(db.query(
        "SELECT public.create_shared_story_with_registered_uploads_v1($1, $2, $3, $4, $5, $6, $7::jsonb, $8)",
        [storyId, ownerId, "Test Member", null, "media", "", JSON.stringify([attachment]), null],
      )).rejects.toThrow();

      expect((await db.query(
        "SELECT count(*)::int AS count FROM public.stories WHERE id = $1",
        [storyId],
      )).rows).toEqual([{ count: 0 }]);
      expect((await db.query(
        "SELECT count(*)::int AS count FROM public.story_media_cleanup_jobs WHERE object_path = $1",
        [objectPath],
      )).rows).toEqual([{ count: 1 }]);
    } finally { await db.close(); }
  }, 60000);

  it("creates Supabase messages atomically with membership checks and stable replay", async () => {
    const db = await freshDb();
    try {
      for (const { name, sql } of await migrations()) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed`, { cause: e }); }
      }

      const alice = "44444444-5555-4666-8777-888888888888";
      const bob = "55555555-6666-4777-8888-999999999999";
      await db.query("INSERT INTO auth.users(id, email) VALUES ($1, $2), ($3, $4)", [
        alice, "message-alice@example.test", bob, "message-bob@example.test",
      ]);
      await db.query("INSERT INTO public.conversations(id) VALUES ('dm-atomic-test')");
      await db.query(
        "INSERT INTO public.conversation_participants(conversation_id,user_id) VALUES ('dm-atomic-test',$1),('dm-atomic-test',$2)",
        [alice, bob],
      );

      const messageId = "00000000-0000-4000-8000-000000000199";
      const args = [messageId, "dm-atomic-test", alice, "Hello from the database"];
      const send = () => db.query(
        "SELECT public.create_conversation_message_idempotent_v1($1::uuid,$2,$3::uuid,$4) AS result",
        args,
      );
      const first = await send();
      expect(first.rows[0].result).toMatchObject({
        id: messageId,
        conversation_id: "dm-atomic-test",
        sender_id: alice,
        content: "Hello from the database",
        replayed: false,
      });
      const firstLastMessage = await db.query(
        "SELECT last_message,last_message_at FROM public.conversations WHERE id='dm-atomic-test'",
      );

      const replay = await send();
      expect(replay.rows[0].result).toMatchObject({ id: messageId, replayed: true });
      const replayLastMessage = await db.query(
        "SELECT last_message,last_message_at FROM public.conversations WHERE id='dm-atomic-test'",
      );
      expect(replayLastMessage.rows).toEqual(firstLastMessage.rows);
      expect((await db.query(
        "SELECT count(*)::int AS count FROM public.messages WHERE id=$1",
        [messageId],
      )).rows).toEqual([{ count: 1 }]);

      await expect(db.query(
        "SELECT public.create_conversation_message_idempotent_v1($1::uuid,$2,$3::uuid,$4)",
        [messageId, "dm-atomic-test", alice, "different content"],
      )).rejects.toMatchObject({ code: "23505" });

      await expect(db.query(
        "SELECT public.create_conversation_message_idempotent_v1($1::uuid,$2,$3::uuid,$4)",
        ["00000000-0000-4000-8000-000000000200", "dm-atomic-test", "66666666-7777-4888-8999-aaaaaaaaaaaa", "not a member"],
      )).rejects.toMatchObject({ code: "42501" });

      const grants = await db.query(`
        SELECT
          has_function_privilege('anon','public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)','EXECUTE') AS anon,
          has_function_privilege('authenticated','public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)','EXECUTE') AS authenticated,
          has_function_privilege('service_role','public.create_conversation_message_idempotent_v1(uuid,text,uuid,text)','EXECUTE') AS service
      `);
      expect(grants.rows).toEqual([{ anon: false, authenticated: false, service: true }]);
    } finally {
      await db.close();
    }
  }, 60000);

  it("re-applies the additive foundation migrations on the complete schema", async () => {
    const db = await freshDb();
    try {
      const files = await migrations();
      for (const { name, sql } of files) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed`, { cause: e }); }
      }
      // 0001 uses unconditional CREATE POLICY and does not claim replay safety.
      for (const { name, sql } of files.filter(f => /^000[5-9]|^001[01]/.test(f.name))) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Re-apply ${name} failed`, { cause: e }); }
      }
      expect((await db.query("SELECT to_regclass('public.tiered_post_votes') AS votes")).rows).toEqual([{ votes: "tiered_post_votes" }]);
    } finally { await db.close(); }
  }, 60000);
  it("keeps direct content access and legacy Firebase provisioning disabled", async () => {
    const db = await freshDb();
    try {
      for (const { name, sql } of await migrations()) {
        try { await db.exec(sql); } catch (e) { throw new Error(`Migration ${name} failed`, { cause: e }); }
      }

      const contentGrants = await db.query(`
        SELECT
          has_table_privilege('anon','public.profiles','SELECT') AS anon_profiles,
          has_table_privilege('authenticated','public.profiles','SELECT') AS auth_profiles,
          has_table_privilege('service_role','public.profiles','SELECT') AS service_profiles,
          has_table_privilege('anon','public.posts','SELECT') AS anon_posts,
          has_table_privilege('authenticated','public.posts','SELECT') AS auth_posts,
          has_table_privilege('service_role','public.posts','SELECT') AS service_posts,
          has_table_privilege('anon','public.comments','SELECT') AS anon_comments,
          has_table_privilege('authenticated','public.comments','SELECT') AS auth_comments,
          has_table_privilege('service_role','public.comments','SELECT') AS service_comments,
          has_table_privilege('anon','public.reactions','SELECT') AS anon_reactions,
          has_table_privilege('authenticated','public.reactions','SELECT') AS auth_reactions,
          has_table_privilege('service_role','public.reactions','SELECT') AS service_reactions,
          has_table_privilege('anon','public.communities','SELECT') AS anon_communities,
          has_table_privilege('authenticated','public.communities','SELECT') AS auth_communities,
          has_table_privilege('service_role','public.communities','SELECT') AS service_communities,
          has_table_privilege('anon','public.community_members','SELECT') AS anon_members,
          has_table_privilege('authenticated','public.community_members','SELECT') AS auth_members,
          has_table_privilege('service_role','public.community_members','SELECT') AS service_members
      `);
      expect(contentGrants.rows).toEqual([{
        anon_profiles: false, auth_profiles: false, service_profiles: true,
        anon_posts: false, auth_posts: false, service_posts: true,
        anon_comments: false, auth_comments: false, service_comments: true,
        anon_reactions: false, auth_reactions: false, service_reactions: true,
        anon_communities: false, auth_communities: false, service_communities: true,
        anon_members: false, auth_members: false, service_members: true,
      }]);

      const legacyIdentity = await db.query(`
        SELECT
          to_regprocedure('public.provision_firebase_identity(text)') IS NULL AS not_public,
          to_regprocedure('private.provision_firebase_identity(text)') IS NOT NULL AS retained_private,
          has_function_privilege('anon','private.provision_firebase_identity(text)','EXECUTE') AS anon_execute,
          has_function_privilege('authenticated','private.provision_firebase_identity(text)','EXECUTE') AS auth_execute,
          has_function_privilege('service_role','private.provision_firebase_identity(text)','EXECUTE') AS service_execute,
          has_table_privilege('anon','public.user_identity_map','SELECT') AS anon_map_select,
          has_table_privilege('authenticated','public.user_identity_map','SELECT') AS auth_map_select,
          has_table_privilege('service_role','public.user_identity_map','SELECT') AS service_map_select
      `);
      expect(legacyIdentity.rows).toEqual([{
        not_public: true,
        retained_private: true,
        anon_execute: false,
        auth_execute: false,
        service_execute: false,
        anon_map_select: false,
        auth_map_select: false,
        service_map_select: false,
      }]);

      const featureFlags = await db.query(`
        SELECT
          count(*)::int AS total,
          count(*) FILTER (WHERE enabled)::int AS enabled_count,
          has_table_privilege('anon','public.server_feature_flags','SELECT') AS anon_select,
          has_table_privilege('authenticated','public.server_feature_flags','SELECT') AS auth_select,
          has_table_privilege('service_role','public.server_feature_flags','SELECT') AS service_select
        FROM public.server_feature_flags
      `);
      expect(featureFlags.rows).toEqual([{
        total: 27,
        enabled_count: 0,
        anon_select: false,
        auth_select: false,
        service_select: true,
      }]);
    } finally {
      await db.close();
    }
  }, 60000);

});
