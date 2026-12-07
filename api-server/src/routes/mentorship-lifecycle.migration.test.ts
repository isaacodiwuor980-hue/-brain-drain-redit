import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const expertId = "10000000-0000-4000-8000-000000000001";
const topicId = "learning";
const requestOperation = "20000000-0000-4000-8000-000000000001";

let db: PGlite;

async function scalar<T>(sql: string, params: unknown[] = []): Promise<T> {
  const result = await db.query<{ value: T }>(sql, params);
  return result.rows[0].value;
}

async function createRequest(operationId = requestOperation, goal = "Learn system design") {
  return scalar<Record<string, unknown>>(
    "SELECT public.create_mentorship_request_v1($1::uuid,$2::uuid,$3::text,$4::text,$5::timestamptz,$6::uuid) AS value",
    [alice, expertId, topicId, goal, "2030-01-01T00:00:00.000Z", operationId],
  );
}

async function transition(
  actorId: string,
  mentorshipId: string,
  action: string,
  revision: number,
  operationId: string,
  notes: string | null = null,
) {
  return scalar<Record<string, unknown>>(
    "SELECT public.transition_mentorship_v1($1::uuid,$2::uuid,$3::text,$4::bigint,$5::uuid,$6::text) AS value",
    [actorId, mentorshipId, action, revision, operationId, notes],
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
    CREATE TABLE public.topics (id text PRIMARY KEY);
    CREATE TABLE public.experts (
      id uuid PRIMARY KEY,
      user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      credential_status text NOT NULL,
      is_public boolean NOT NULL DEFAULT false
    );
    CREATE TABLE public.mentors (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      expert_id uuid NOT NULL REFERENCES public.experts(id) ON DELETE CASCADE,
      mentor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      mentee_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      topic_id text REFERENCES public.topics(id) ON DELETE SET NULL,
      status text NOT NULL DEFAULT 'requested'
        CHECK (status IN ('requested','accepted','active','completed','declined','cancelled')),
      goal text,
      started_at timestamptz,
      ends_at timestamptz,
      completed_at timestamptz,
      completion_notes text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.server_feature_flags (name text PRIMARY KEY, enabled boolean NOT NULL);
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002'),
      ('00000000-0000-4000-8000-000000000003');
    INSERT INTO public.topics(id) VALUES ('learning');
    INSERT INTO public.experts(id,user_id,credential_status,is_public)
      VALUES ('10000000-0000-4000-8000-000000000001',
              '00000000-0000-4000-8000-000000000002','verified',true),
             ('10000000-0000-4000-8000-000000000003',
              '00000000-0000-4000-8000-000000000003','verified',false);
  `);
  await db.exec(await readFile("supabase/migrations/0058_atomic_mentorship_lifecycle.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  // Isolate every case. Receipts from another test must never make a test
  // pass by replaying an earlier operation with the same UUID.
  await db.exec(`
    DELETE FROM public.mentorship_operations;
    DELETE FROM public.mentors;
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002'),
      ('00000000-0000-4000-8000-000000000003')
    ON CONFLICT (id) DO NOTHING;
    UPDATE public.experts
       SET user_id = '00000000-0000-4000-8000-000000000002',
           credential_status = 'verified',
           is_public = true
     WHERE id = '10000000-0000-4000-8000-000000000001';
    UPDATE public.experts
       SET credential_status = 'pending_review', is_public = false
     WHERE id = '10000000-0000-4000-8000-000000000002';
    UPDATE public.experts
       SET credential_status = 'verified', is_public = false
     WHERE id = '10000000-0000-4000-8000-000000000003';
  `);
});

describe("atomic mentorship lifecycle migration (disposable PGlite)", () => {
  it("creates a request from a verified expert and safely replays the same operation", async () => {
    const first = await createRequest();
    const replay = await createRequest();
    expect(first).toMatchObject({ status: "requested", revision: 0, mentor_user_id: bob, mentee_user_id: alice });
    expect(replay.id).toBe(first.id);
    expect(replay.replayed).toBe(true);
    const rows = await db.query("SELECT id FROM public.mentors");
    expect(rows.rows).toHaveLength(1);
  });

  it("rejects operation-ID reuse with a different request payload", async () => {
    await createRequest();
    await expect(createRequest(requestOperation, "Different goal")).rejects.toMatchObject({ code: "23505" });
  });

  it("rejects unverified or private experts, self-mentoring and expired terms", async () => {
    await db.query(
      "INSERT INTO public.experts(id,user_id,credential_status,is_public) VALUES ($1,$2,'pending_review',true)",
      ["10000000-0000-4000-8000-000000000002", outsider],
    );
    await expect(scalar(
      "SELECT public.create_mentorship_request_v1($1::uuid,$2::uuid,NULL,NULL,NULL,$3::uuid) AS value",
      [alice, "10000000-0000-4000-8000-000000000003", "20000000-0000-4000-8000-000000000007"],
    )).rejects.toMatchObject({ code: "23514" });
    await expect(scalar(
      "SELECT public.create_mentorship_request_v1($1::uuid,$2::uuid,NULL,NULL,NULL,$3::uuid) AS value",
      [alice, "10000000-0000-4000-8000-000000000002", "20000000-0000-4000-8000-000000000002"],
    )).rejects.toMatchObject({ code: "23514" });
    await expect(scalar(
      "SELECT public.create_mentorship_request_v1($1::uuid,$2::uuid,NULL,NULL,NULL,$3::uuid) AS value",
      [bob, expertId, "20000000-0000-4000-8000-000000000003"],
    )).rejects.toMatchObject({ code: "22023" });
    await expect(scalar(
      "SELECT public.create_mentorship_request_v1($1::uuid,$2::uuid,NULL,NULL,$3::timestamptz,$4::uuid) AS value",
      [alice, expertId, "2020-01-01T00:00:00.000Z", "20000000-0000-4000-8000-000000000004"],
    )).rejects.toMatchObject({ code: "22023" });
  });

  it("allows exactly one open mentorship for a mentee/expert pair", async () => {
    await createRequest();
    await expect(createRequest("20000000-0000-4000-8000-000000000005")).rejects.toMatchObject({ code: "23505" });
  });

  it("rechecks current public verified-expert status when accepting or starting", async () => {
    const created = await createRequest("20000000-0000-4000-8000-000000000009");
    const id = String(created.id);
    await db.query("UPDATE public.experts SET is_public = false WHERE id = $1", [expertId]);
    await expect(transition(bob, id, "accept", 0, "30000000-0000-4000-8000-000000000014"))
      .rejects.toMatchObject({ code: "23514" });
    await db.query("UPDATE public.experts SET is_public = true WHERE id = $1", [expertId]);
    await transition(bob, id, "accept", 0, "30000000-0000-4000-8000-000000000015");
    await db.query("UPDATE public.experts SET credential_status = 'rejected' WHERE id = $1", [expertId]);
    await expect(transition(bob, id, "start", 1, "30000000-0000-4000-8000-000000000016"))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("does not let another participant's operation receipt block account erasure", async () => {
    const created = await createRequest("20000000-0000-4000-8000-000000000010");
    const id = String(created.id);
    await transition(bob, id, "accept", 0, "30000000-0000-4000-8000-000000000017");
    await db.query("DELETE FROM auth.users WHERE id = $1", [alice]);
    const remaining = await db.query("SELECT id FROM public.mentors WHERE id = $1", [id]);
    const receipts = await db.query("SELECT operation_id FROM public.mentorship_operations WHERE mentorship_id = $1", [id]);
    expect(remaining.rows).toHaveLength(0);
    expect(receipts.rows).toHaveLength(0);
  });

  it("enforces participant roles, state transitions and expected revisions", async () => {
    const created = await createRequest();
    const id = String(created.id);

    await expect(transition(outsider, id, "accept", 0, "30000000-0000-4000-8000-000000000001"))
      .rejects.toMatchObject({ code: "42501" });
    const accepted = await transition(bob, id, "accept", 0, "30000000-0000-4000-8000-000000000001");
    expect(accepted).toMatchObject({ status: "accepted", revision: 1, replayed: false });

    const replay = await transition(bob, id, "accept", 0, "30000000-0000-4000-8000-000000000001");
    expect(replay).toMatchObject({ status: "accepted", revision: 1, replayed: true });

    await expect(transition(bob, id, "start", 0, "30000000-0000-4000-8000-000000000002"))
      .rejects.toMatchObject({ code: "40001" });
    const active = await transition(bob, id, "start", 1, "30000000-0000-4000-8000-000000000002");
    expect(active).toMatchObject({ status: "active", revision: 2 });

    const completed = await transition(alice, id, "complete", 2, "30000000-0000-4000-8000-000000000003", "Goal achieved");
    expect(completed).toMatchObject({ status: "completed", revision: 3, completion_notes: "Goal achieved" });
    await expect(transition(alice, id, "cancel", 3, "30000000-0000-4000-8000-000000000004"))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("permits the mentee to cancel a pending request before acceptance", async () => {
    const created = await createRequest("20000000-0000-4000-8000-000000000008");
    const id = String(created.id);
    const cancelled = await transition(alice, id, "cancel", 0, "30000000-0000-4000-8000-000000000013");
    expect(cancelled).toMatchObject({ status: "cancelled", revision: 1 });
  });

  it("permits the mentee to cancel an accepted request and records the revision", async () => {
    const created = await createRequest("20000000-0000-4000-8000-000000000006");
    const id = String(created.id);
    await transition(bob, id, "accept", 0, "30000000-0000-4000-8000-000000000011");
    const cancelled = await transition(alice, id, "cancel", 1, "30000000-0000-4000-8000-000000000012");
    expect(cancelled).toMatchObject({ status: "cancelled", revision: 2 });
  });

  it("revokes direct service-role mutation and exposes only the gated RPCs", async () => {
    const grants = await db.query<{ can_insert: boolean; can_select: boolean; can_execute: boolean }>(`
      SELECT
        has_table_privilege('service_role','public.mentors','INSERT') AS can_insert,
        has_table_privilege('service_role','public.mentors','SELECT') AS can_select,
        has_function_privilege('service_role','public.create_mentorship_request_v1(uuid,uuid,text,text,timestamptz,uuid)','EXECUTE') AS can_execute
    `);
    expect(grants.rows[0]).toEqual({ can_insert: false, can_select: true, can_execute: true });
    const browserExec = await db.query<{ can_execute: boolean }>(`
      SELECT has_function_privilege('authenticated','public.create_mentorship_request_v1(uuid,uuid,text,text,timestamptz,uuid)','EXECUTE') AS can_execute
    `);
    expect(browserExec.rows[0].can_execute).toBe(false);
  });
});
