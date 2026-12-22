import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const ownerId = "00000000-0000-4000-8000-000000000001";
const uploadId = "00000000-0000-4000-8000-000000000002";
const objectId = "00000000-0000-4000-8000-000000000003";
const objectPath = `${ownerId}/${objectId}.jpg`;
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;

    CREATE TABLE public.stories (
      id text PRIMARY KEY,
      user_id uuid NOT NULL,
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(attachments) = 'array')
    );

    CREATE TABLE public.story_media_upload_registry (
      upload_id uuid PRIMARY KEY,
      owner_id uuid NOT NULL,
      object_path text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.story_media_cleanup_jobs (
      job_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      story_id text NOT NULL,
      owner_id uuid NOT NULL,
      object_path text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      attempts integer NOT NULL DEFAULT 0,
      last_error_code text,
      completed_at timestamptz,
      UNIQUE (story_id, object_path)
    );

    ALTER TABLE public.story_media_upload_registry ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.story_media_cleanup_jobs ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.story_media_upload_registry, public.story_media_cleanup_jobs
      FROM PUBLIC, anon, authenticated;
    GRANT ALL ON public.story_media_upload_registry, public.story_media_cleanup_jobs
      TO service_role;

  `);
  await db.exec(await readFile(
    "supabase/migrations/0065_queue_unpublished_story_media_deletes.sql",
    "utf8",
  ));
  await db.exec(await readFile(
    "supabase/migrations/20261222120000_story_media_path_regex_hardening_v1.sql",
    "utf8",
  ));
}, 30_000);

beforeEach(async () => {
  await db.exec(`
    DELETE FROM public.stories;
    DELETE FROM public.story_media_cleanup_jobs;
    DELETE FROM public.story_media_upload_registry;
    INSERT INTO public.story_media_upload_registry(upload_id, owner_id, object_path)
    VALUES ('${uploadId}', '${ownerId}', '${objectPath}');
  `);
});

afterAll(async () => {
  await db?.close();
});

async function queue(owner: string, paths: string[]) {
  return (await db.query<{ result: Record<string, unknown> }>(
    "SELECT public.queue_unpublished_story_media_delete_v1($1::uuid,$2::text[]) AS result",
    [owner, paths],
  )).rows[0].result;
}

describe("Story unpublished-media deletion RPC (synthetic PGlite only)", () => {
  it("queues a registered unpublished upload and consumes its registry row atomically", async () => {
    const result = await queue(ownerId, [objectPath]);
    expect(result).toEqual({ queued: 1, paths: [objectPath] });

    const registry = await db.query(
      "SELECT upload_id FROM public.story_media_upload_registry WHERE object_path = $1",
      [objectPath],
    );
    expect(registry.rows).toHaveLength(0);

    const jobs = await db.query(
      "SELECT story_id, owner_id, object_path, completed_at FROM public.story_media_cleanup_jobs",
    );
    expect(jobs.rows).toEqual([{
      story_id: `upload-${uploadId}`,
      owner_id: ownerId,
      object_path: objectPath,
      completed_at: null,
    }]);
  });

  it("refuses to queue media already attached to a published Story", async () => {
    await db.query(
      "INSERT INTO public.stories(id,user_id,attachments) VALUES ($1,$2,$3::jsonb)",
      ["story-1", ownerId, JSON.stringify([{ kind: "image", url: objectPath }])],
    );

    await expect(queue(ownerId, [objectPath])).rejects.toMatchObject({ code: "23514" });

    const registry = await db.query(
      "SELECT upload_id FROM public.story_media_upload_registry WHERE object_path = $1",
      [objectPath],
    );
    const jobs = await db.query(
      "SELECT job_id FROM public.story_media_cleanup_jobs WHERE object_path = $1",
      [objectPath],
    );
    expect(registry.rows).toHaveLength(1);
    expect(jobs.rows).toHaveLength(0);
  });

  it("rejects a non-literal extension separator in a media object path", async () => {
    const invalidPath = `${ownerId}/${objectId}Xjpg`;
    await expect(queue(ownerId, [invalidPath])).rejects.toMatchObject({ code: "22023" });
    const jobs = await db.query("SELECT job_id FROM public.story_media_cleanup_jobs");
    expect(jobs.rows).toHaveLength(0);
  });

  it("rejects an unregistered upload without creating a cleanup job", async () => {
    const missingPath = `${ownerId}/00000000-0000-4000-8000-000000000004.png`;
    await expect(queue(ownerId, [missingPath])).rejects.toMatchObject({ code: "P0002" });
    const jobs = await db.query("SELECT job_id FROM public.story_media_cleanup_jobs");
    expect(jobs.rows).toHaveLength(0);
  });

  it("rejects cross-account paths, duplicate paths and oversized batches", async () => {
    const otherOwner = "00000000-0000-4000-8000-000000000099";
    await expect(queue(otherOwner, [objectPath])).rejects.toMatchObject({ code: "22023" });
    await expect(queue(ownerId, [objectPath, objectPath])).rejects.toMatchObject({ code: "22023" });
    await expect(queue(ownerId, Array.from({ length: 11 }, (_, i) =>
      `${ownerId}/00000000-0000-4000-8000-${String(i).padStart(12, "0")}.jpg`,
    ))).rejects.toMatchObject({ code: "22023" });
    const jobs = await db.query("SELECT job_id FROM public.story_media_cleanup_jobs");
    expect(jobs.rows).toHaveLength(0);
  });

  it("keeps the RPC unavailable to browser roles", async () => {
    const privileges = await db.query(`
      SELECT
        has_function_privilege('anon','public.queue_unpublished_story_media_delete_v1(uuid,text[])','EXECUTE') AS anon_execute,
        has_function_privilege('authenticated','public.queue_unpublished_story_media_delete_v1(uuid,text[])','EXECUTE') AS auth_execute,
        has_function_privilege('service_role','public.queue_unpublished_story_media_delete_v1(uuid,text[])','EXECUTE') AS service_execute
    `);
    expect(privileges.rows).toEqual([{
      anon_execute: false,
      auth_execute: false,
      service_execute: true,
    }]);
  });
});
