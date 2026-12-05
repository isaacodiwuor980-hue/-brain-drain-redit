import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
let operationSequence = 0;

let db: PGlite;

function nextOperationId() {
  operationSequence += 1;
  return `10000000-0000-4000-8000-${String(operationSequence).padStart(12, "0")}`;
}

async function scalar<T>(sql: string, params: unknown[] = []): Promise<T> {
  const result = await db.query<{ value: T }>(sql, params);
  return result.rows[0].value;
}

async function start(userId = alice) {
  return scalar<Record<string, unknown>>(
    "SELECT public.start_onboarding_v1($1::uuid) AS value",
    [userId],
  );
}

async function advance(
  userId: string,
  revision: number,
  nextStep: string,
  scratch: Record<string, unknown>,
  operationId = nextOperationId(),
) {
  return scalar<Record<string, unknown>>(
    "SELECT public.advance_onboarding_v2($1::uuid,$2::bigint,$3::text,$4::jsonb,$5::uuid) AS value",
    [userId, revision, nextStep, JSON.stringify(scratch), operationId],
  );
}

async function row(userId = alice) {
  return scalar<Record<string, unknown>>(
    "SELECT to_jsonb(o) AS value FROM public.onboarding o WHERE user_id = $1::uuid",
    [userId],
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
    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      display_name text NOT NULL DEFAULT '',
      bio text NOT NULL DEFAULT '',
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.onboarding (
      user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      current_step text NOT NULL DEFAULT 'profile'
        CHECK (current_step IN ('profile','interests','personality','experts','done')),
      profile_completed_at timestamptz,
      interests_completed_at timestamptz,
      personality_completed_at timestamptz,
      experts_completed_at timestamptz,
      completed_at timestamptz,
      scratch jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO auth.users(id) VALUES
      ('00000000-0000-4000-8000-000000000001'),
      ('00000000-0000-4000-8000-000000000002');
    INSERT INTO public.profiles(id,display_name,bio) VALUES
      ('00000000-0000-4000-8000-000000000001','Alice old','Old bio'),
      ('00000000-0000-4000-8000-000000000002','Bob','Bob bio');
  `);
  await db.exec(await readFile("supabase/migrations/0041_versioned_onboarding_state.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/0042_strict_onboarding_json_validation.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/0043_commit_onboarding_profile_fields.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/0059_idempotent_onboarding_operations.sql", "utf8"));
}, 30_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  operationSequence = 0;
  await db.exec("TRUNCATE public.onboarding, public.onboarding_operations");
  await db.query(
    "UPDATE public.profiles SET display_name = CASE WHEN id = $1::uuid THEN 'Alice old' ELSE 'Bob' END, bio = CASE WHEN id = $1::uuid THEN 'Old bio' ELSE 'Bob bio' END",
    [alice],
  );
});

describe("idempotent onboarding migrations (disposable PGlite)", () => {
  it("starts once and returns the existing revision on retry", async () => {
    const first = await start();
    const retry = await start();
    expect(first).toMatchObject({ user_id: alice, current_step: "profile", revision: 0, scratch: {} });
    expect(retry).toMatchObject({ user_id: alice, current_step: "profile", revision: 0 });
    expect((await db.query("SELECT user_id FROM public.onboarding")).rows).toEqual([{ user_id: alice }]);
  });

  it("commits the profile update and replays a lost response without applying twice", async () => {
    await start();
    const operationId = nextOperationId();
    const scratch = { displayName: "Alice Updated", bio: "Updated bio" };
    const first = await advance(alice, 0, "interests", scratch, operationId);
    const replay = await advance(alice, 0, "interests", scratch, operationId);

    expect(first).toMatchObject({
      user_id: alice,
      current_step: "interests",
      revision: 1,
      scratch,
      replayed: false,
    });
    expect(replay).toMatchObject({ current_step: "interests", revision: 1, replayed: true });
    expect((await db.query("SELECT display_name,bio FROM public.profiles WHERE id=$1", [alice])).rows)
      .toEqual([{ display_name: "Alice Updated", bio: "Updated bio" }]);
    expect((await row()).revision).toBe(1);
    expect((await db.query("SELECT operation_id FROM public.onboarding_operations")).rows)
      .toHaveLength(1);
  });

  it("rejects operation-ID reuse with different intent", async () => {
    await start();
    const operationId = nextOperationId();
    await advance(alice, 0, "interests", { displayName: "Alice" }, operationId);
    await expect(advance(alice, 0, "interests", { displayName: "Mallory" }, operationId))
      .rejects.toMatchObject({ code: "23505" });
    expect((await db.query("SELECT display_name FROM public.profiles WHERE id=$1", [alice])).rows)
      .toEqual([{ display_name: "Alice" }]);
    expect(await row()).toMatchObject({ revision: 1, current_step: "interests" });
  });

  it("rejects malformed profile input without changing profile or onboarding state", async () => {
    await start();
    const invalid = [
      {},
      { displayName: "" },
      { displayName: "A" },
      { displayName: "Alice", unknown: true },
      { displayName: "Alice", bio: 5 },
      { displayName: "Alice", bio: "x".repeat(2001) },
    ];
    for (const scratch of invalid) {
      await expect(advance(alice, 0, "interests", scratch)).rejects.toMatchObject({ code: "22023" });
    }
    expect((await db.query("SELECT display_name,bio FROM public.profiles WHERE id=$1", [alice])).rows)
      .toEqual([{ display_name: "Alice old", bio: "Old bio" }]);
    expect(await row()).toMatchObject({ current_step: "profile", revision: 0, scratch: {} });
  });

  it("validates interests, normalizes duplicate detection and preserves previous scratch", async () => {
    await start();
    await advance(alice, 0, "interests", { displayName: "Alice", bio: "Bio" });
    const interests = ["engineering", "design", "research"];
    const result = await advance(alice, 1, "personality", { interests });
    expect(result).toMatchObject({
      current_step: "personality",
      revision: 2,
      scratch: { displayName: "Alice", bio: "Bio", interests },
      replayed: false,
    });
  });

  it("rejects duplicate, blank, oversized and non-string interests", async () => {
    await start();
    await advance(alice, 0, "interests", { displayName: "Alice" });
    const invalid = [
      ["Science", " science "],
      [""],
      ["x".repeat(41)],
      [5],
      Array.from({ length: 31 }, (_, i) => `topic-${i}`),
    ];
    for (const interests of invalid) {
      await expect(advance(alice, 1, "personality", { interests })).rejects.toMatchObject({ code: "22023" });
    }
    expect(await row()).toMatchObject({ current_step: "interests", revision: 1 });
  });

  it("requires strict sequence, empty payloads for later steps and current revisions", async () => {
    await start();
    await expect(advance(alice, 0, "personality", {})).rejects.toMatchObject({ code: "22023" });
    await advance(alice, 0, "interests", { displayName: "Alice" });
    await expect(advance(alice, 1, "done", {})).rejects.toMatchObject({ code: "22023" });
    await expect(advance(alice, 0, "personality", {})).rejects.toMatchObject({ code: "40001" });
    await advance(alice, 1, "personality", { interests: ["engineering"] });
    await advance(alice, 2, "experts", {});
    const done = await advance(alice, 3, "done", {});
    expect(done).toMatchObject({ current_step: "done", revision: 4, replayed: false });
    expect(done.completed_at).toBeTruthy();
  });

  it("does not permit one account to advance another account's onboarding row", async () => {
    await start();
    await expect(advance(bob, 0, "interests", { displayName: "Bob" }))
      .rejects.toMatchObject({ code: "P0002" });
    expect(await row()).toMatchObject({ user_id: alice, current_step: "profile", revision: 0 });
  });

  it("grants only the receipt-backed server mutation RPC", async () => {
    const grants = await db.query<{
      anonStart: boolean;
      authenticatedAdvance: boolean;
      serviceStart: boolean;
      legacyServiceAdvance: boolean;
      serviceAdvanceV2: boolean;
      serviceCanReadReceipts: boolean;
      serviceCanWriteReceipts: boolean;
    }>(`
      SELECT
        has_function_privilege('anon','public.start_onboarding_v1(uuid)','EXECUTE') AS "anonStart",
        has_function_privilege('authenticated','public.advance_onboarding_v2(uuid,bigint,text,jsonb,uuid)','EXECUTE') AS "authenticatedAdvance",
        has_function_privilege('service_role','public.start_onboarding_v1(uuid)','EXECUTE') AS "serviceStart",
        has_function_privilege('service_role','public.advance_onboarding_v1(uuid,bigint,text,jsonb)','EXECUTE') AS "legacyServiceAdvance",
        has_function_privilege('service_role','public.advance_onboarding_v2(uuid,bigint,text,jsonb,uuid)','EXECUTE') AS "serviceAdvanceV2",
        has_table_privilege('service_role','public.onboarding_operations','SELECT') AS "serviceCanReadReceipts",
        has_table_privilege('service_role','public.onboarding_operations','INSERT') AS "serviceCanWriteReceipts"
    `);
    expect(grants.rows[0]).toEqual({
      anonStart: false,
      authenticatedAdvance: false,
      serviceStart: true,
      legacyServiceAdvance: false,
      serviceAdvanceV2: true,
      serviceCanReadReceipts: false,
      serviceCanWriteReceipts: false,
    });
  });
});
