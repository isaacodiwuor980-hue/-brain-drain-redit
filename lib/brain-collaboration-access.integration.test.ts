import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

let db: PGlite;
const owner = "00000000-0000-4000-8000-000000000001";
const collaborator = "00000000-0000-4000-8000-000000000002";
const expertId = "20000000-0000-4000-8000-000000000001";
const ownerExpertId = "20000000-0000-4000-8000-000000000002";
const stranger = "00000000-0000-4000-8000-000000000003";
const brainId = "brain-text-id-1";
const grantOperation = "10000000-0000-4000-8000-000000000001";
const revokeOperation = "10000000-0000-4000-8000-000000000002";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    INSERT INTO auth.users(id) VALUES
      ('${owner}'), ('${collaborator}'), ('${stranger}');

    CREATE TABLE public.experts (
      id uuid PRIMARY KEY,
      user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      display_name text NOT NULL,
      expertise text NOT NULL,
      credential_status text NOT NULL,
      is_public boolean NOT NULL DEFAULT false
    );
    INSERT INTO public.experts(id, user_id, display_name, expertise, credential_status, is_public)
      VALUES
        ('${expertId}', '${collaborator}', 'Verified Expert', 'Systems', 'verified', true),
        ('${ownerExpertId}', '${owner}', 'Owner Expert', 'Testing', 'verified', true);

    CREATE TABLE public.brains (
      id text PRIMARY KEY,
      author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      title text NOT NULL,
      category text NOT NULL DEFAULT '',
      description text NOT NULL DEFAULT '',
      root_node_id text,
      is_public boolean NOT NULL DEFAULT false,
      is_favorite boolean NOT NULL DEFAULT false,
      repo_status text,
      active_branch text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.brain_nodes (
      id text PRIMARY KEY,
      brain_id text NOT NULL REFERENCES public.brains(id) ON DELETE CASCADE,
      node_type text NOT NULL CHECK (node_type IN ('question', 'outcome')),
      question_text text,
      result_text text,
      next_steps text,
      if_true_node_id text,
      if_false_node_id text,
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      position jsonb
    );
    CREATE TABLE public.server_feature_flags (
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO public.brains(id, author_id, title, is_public)
      VALUES ('${brainId}', '${owner}', 'Private Research Brain', false);
    INSERT INTO public.brain_nodes(id, brain_id, node_type, question_text, attachments)
      VALUES ('node-root', '${brainId}', 'question', 'How should I approach this?', '[{"privatePath":"owner-only/object"}]'::jsonb);
  `);
  await db.exec(await readFile("supabase/proposals/brain_collaboration_access_v1.sql", "utf8"));
});

beforeEach(async () => {
  await db.exec(`
    TRUNCATE public.brain_collaboration_operation_receipts,
      public.brain_collaboration_events,
      public.brain_collaboration_grants CASCADE
  `);
});

afterAll(async () => {
  await db.close();
});

async function asService<T>(query: string, params: unknown[] = []) {
  await db.exec("SET ROLE service_role");
  try {
    return await db.query<T>(query, params);
  } finally {
    await db.exec("RESET ROLE");
  }
}

async function setGrant(
  actor = owner,
  target = expertId,
  permission = "view",
  operationId = grantOperation,
  expiresAt: string | null = null,
) {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_set_grant_v1($1::uuid,$2::text,$3::uuid,$4::text,$5::timestamptz,$6::uuid) AS result",
    [actor, brainId, target, permission, expiresAt, operationId],
  );
}

async function revokeGrant(actor: string, grantId: string, operationId = revokeOperation) {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_revoke_grant_v1($1::uuid,$2::text,$3::uuid,$4::uuid) AS result",
    [actor, brainId, grantId, operationId],
  );
}

describe("Brain collaboration access grants (synthetic PostgreSQL)", () => {
  it("allows only the Brain owner to create a scoped grant", async () => {
    const response = await setGrant(owner, expertId, "view", grantOperation);
    expect(response.rows[0].result).toMatchObject({
      grant: {
        brainId,
        expertId,
        permission: "view",
        status: "active",
      },
      replayed: false,
    });
    await expect(setGrant(stranger, expertId, "view", "10000000-0000-4000-8000-000000000003")).rejects.toMatchObject({ code: "42501" });
    await expect(setGrant(owner, ownerExpertId, "view", "10000000-0000-4000-8000-000000000004")).rejects.toMatchObject({ code: "22023" });
  });

  it("replays the same operation without creating another grant or audit event", async () => {
    const first = await setGrant(owner, expertId, "comment", grantOperation);
    const second = await setGrant(owner, expertId, "comment", grantOperation);
    expect(second.rows[0].result).toMatchObject({
      grant: { id: (first.rows[0].result.grant as Record<string, unknown>).id, permission: "comment" },
      replayed: true,
    });
    const counts = await db.query<{ grants: number; events: number; receipts: number }>(`
      SELECT
        (SELECT count(*)::int FROM public.brain_collaboration_grants) AS grants,
        (SELECT count(*)::int FROM public.brain_collaboration_events) AS events,
        (SELECT count(*)::int FROM public.brain_collaboration_operation_receipts) AS receipts
    `);
    expect(counts.rows[0]).toEqual({ grants: 1, events: 1, receipts: 1 });
  });

  it("rejects reusing an operation ID for a different permission", async () => {
    await setGrant(owner, expertId, "view", grantOperation);
    await expect(setGrant(owner, expertId, "contribute", grantOperation)).rejects.toMatchObject({ code: "22023" });
  });

  it("lets the owner inspect grants but prevents a collaborator or stranger from listing them", async () => {
    await setGrant(owner, expertId, "review", grantOperation);
    const ownerList = await asService<{ result: Array<Record<string, unknown>> }>(
      "SELECT public.brain_collaboration_list_grants_v1($1::uuid,$2::text) AS result",
      [owner, brainId],
    );
    expect(ownerList.rows[0].result).toHaveLength(1);
    expect(ownerList.rows[0].result[0]).toMatchObject({ expertId, displayName: "Verified Expert", expertise: "Systems", permission: "review" });
    await expect(asService(
      "SELECT public.brain_collaboration_list_grants_v1($1::uuid,$2::text) AS result",
      [collaborator, brainId],
    )).rejects.toMatchObject({ code: "42501" });
  });

  it("lists only active, unexpired Brains shared with the collaborator", async () => {
    await setGrant(owner, expertId, "view", grantOperation);
    const result = await asService<{ result: Array<Record<string, unknown>> }>(
      "SELECT public.brain_collaboration_list_shared_v1($1::uuid) AS result",
      [collaborator],
    );
    expect(result.rows[0].result).toHaveLength(1);
    expect(result.rows[0].result[0]).toMatchObject({
      brain: { id: brainId, title: "Private Research Brain" },
      grant: { permission: "view" },
    });
    await db.query(
      "UPDATE public.brain_collaboration_grants SET expires_at = now() - interval '1 minute' WHERE brain_id = $1",
      [brainId],
    );
    const expired = await asService<{ result: unknown[] }>(
      "SELECT public.brain_collaboration_list_shared_v1($1::uuid) AS result",
      [collaborator],
    );
    expect(expired.rows[0].result).toHaveLength(0);
  });

  it("permits a grantee to read the Brain while withholding private attachment payloads", async () => {
    await setGrant(owner, expertId, "contribute", grantOperation);
    const result = await asService<{ result: Record<string, unknown> }>(
      "SELECT public.brain_collaboration_read_detail_v1($1::uuid,$2::text) AS result",
      [collaborator, brainId],
    );
    expect(result.rows[0].result).toMatchObject({
      brain: { id: brainId, title: "Private Research Brain" },
      access: { permission: "contribute" },
      nodes: [{ id: "node-root", attachments: [] }],
    });
    expect(JSON.stringify(result.rows[0].result)).not.toContain("privatePath");
  });

  it("denies an ungranted stranger and rejects expired grants", async () => {
    await expect(asService(
      "SELECT public.brain_collaboration_read_detail_v1($1::uuid,$2::text)",
      [stranger, brainId],
    )).rejects.toMatchObject({ code: "42501" });
    await setGrant(owner, expertId, "view", grantOperation);
    await db.query(
      "UPDATE public.brain_collaboration_grants SET expires_at = now() - interval '1 second' WHERE brain_id = $1",
      [brainId],
    );
    await expect(asService(
      "SELECT public.brain_collaboration_read_detail_v1($1::uuid,$2::text)",
      [collaborator, brainId],
    )).rejects.toMatchObject({ code: "42501" });
  });

  it("revokes access immediately and makes retries idempotent", async () => {
    const grant = await setGrant(owner, expertId, "view", grantOperation);
    const grantId = (grant.rows[0].result.grant as Record<string, unknown>).id as string;
    const first = await revokeGrant(owner, grantId);
    const replay = await revokeGrant(owner, grantId);
    expect(first.rows[0].result).toMatchObject({ grantId, status: "revoked", replayed: false });
    expect(replay.rows[0].result).toMatchObject({ grantId, status: "revoked", replayed: true });
    await expect(asService(
      "SELECT public.brain_collaboration_read_detail_v1($1::uuid,$2::text)",
      [collaborator, brainId],
    )).rejects.toMatchObject({ code: "42501" });
    const events = await db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.brain_collaboration_events WHERE action = 'revoked'",
    );
    expect(events.rows[0].count).toBe(1);
  });

  it("invalidates old grants after Brain ownership transfer and lets the new owner revoke them", async () => {
    const created = await setGrant(owner, expertId, "view", grantOperation);
    const grantId = (created.rows[0].result.grant as Record<string, unknown>).id as string;

    await db.query("UPDATE public.brains SET author_id = $1::uuid WHERE id = $2", [stranger, brainId]);

    const shared = await asService<{ result: unknown[] }>(
      "SELECT public.brain_collaboration_list_shared_v1($1::uuid) AS result",
      [collaborator],
    );
    expect(shared.rows[0].result).toHaveLength(0);
    await expect(asService(
      "SELECT public.brain_collaboration_read_detail_v1($1::uuid,$2::text)",
      [collaborator, brainId],
    )).rejects.toMatchObject({ code: "42501" });

    await expect(asService(
      "SELECT public.brain_collaboration_list_grants_v1($1::uuid,$2::text)",
      [owner, brainId],
    )).rejects.toMatchObject({ code: "42501" });

    const newOwnerList = await asService<{ result: Array<Record<string, unknown>> }>(
      "SELECT public.brain_collaboration_list_grants_v1($1::uuid,$2::text) AS result",
      [stranger, brainId],
    );
    expect(newOwnerList.rows[0].result).toHaveLength(1);
    expect(newOwnerList.rows[0].result[0]).toMatchObject({ id: grantId, status: "active" });

    const revoked = await asService<{ result: Record<string, unknown> }>(
      "SELECT public.brain_collaboration_revoke_grant_v1($1::uuid,$2::text,$3::uuid,$4::uuid) AS result",
      [stranger, brainId, grantId, revokeOperation],
    );
    expect(revoked.rows[0].result).toMatchObject({ grantId, status: "revoked", replayed: false });

    const stillListed = await asService<{ result: Array<Record<string, unknown>> }>(
      "SELECT public.brain_collaboration_list_grants_v1($1::uuid,$2::text) AS result",
      [stranger, brainId],
    );
    expect(stillListed.rows[0].result[0].status).toBe("revoked");
  });

  it("does not expose direct tables or privileged RPCs to browser roles", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await expect(db.query("SELECT * FROM public.brain_collaboration_grants")).rejects.toThrow();
        await expect(db.query(
          "SELECT public.brain_collaboration_list_shared_v1($1::uuid)",
          [collaborator],
        )).rejects.toThrow();
      } finally {
        await db.exec("RESET ROLE");
      }
    }
    await db.exec("SET ROLE service_role");
    try {
      await expect(db.query("SELECT * FROM public.brain_collaboration_grants")).rejects.toThrow();
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});
