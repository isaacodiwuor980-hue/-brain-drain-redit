import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const alice = "00000000-0000-4000-8000-000000000001";
const bob = "00000000-0000-4000-8000-000000000002";
const op = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let db: PGlite;

const brainSnapshot = (id: string, title = "Brain", rootNodeId: string | null = "node-root") => ({
  id,
  title,
  category: "Research",
  description: "A structured knowledge artifact",
  root_node_id: rootNodeId,
  repo_status: "private",
  active_branch: "main",
  isFavorite: true,
  brain_type: "knowledge",
  summary: "Short summary",
  tags: ["physics", "systems"],
  related_brain_ids: ["related-brain"],
  source_refs: [{ type: "url", id: "https://example.com/source", label: "Source" }],
  contributors: [{ name: "Researcher", role: "Analyst" }],
  // These device-only fields must never be written to the cloud metadata.
  localOwnerId: "device-local-id",
  isDevelopmentSample: true,
});

const nodeSnapshot = (brainId: string, id = "node-root") => ({
  id,
  brain_id: brainId,
  node_type: "question",
  question_text: "Does the evidence support this?",
  result_text: "",
  next_steps: "Review the linked sources",
  if_true_node_id: null as string | null,
  if_false_node_id: null as string | null,
  attachments: [],
  position: { x: 120, y: 80 },
  branch_id: "main",
  forked_from_node_id: null,
  skillRef: { skillId: "skill-1", version: "1", title: "Research", steps: [], insertedAt: 1 },
  habitNote: { habitId: "habit-1", summary: "Read one paper" },
  localOwnerId: "device-local-id",
  isDevelopmentSample: true,
});

async function save(
  actor: string,
  expectedRevision: number,
  operationId: string,
  brain: Record<string, unknown>,
  nodes: unknown[],
) {
  return db.query<{ result: Record<string, unknown> }>(
    "SELECT public.save_brain_snapshot_v1($1::uuid,$2::bigint,$3::uuid,$4::jsonb,$5::jsonb) AS result",
    [actor, expectedRevision, operationId, JSON.stringify(brain), JSON.stringify(nodes)],
  );
}

async function revision(actor: string, brainId: string) {
  return db.query<{ result: Record<string, unknown> }>(
    "SELECT public.read_brain_sync_state_v1($1::uuid,$2::text) AS result",
    [actor, brainId],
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
    INSERT INTO auth.users(id) VALUES ('${alice}'), ('${bob}');

    CREATE TABLE public.server_feature_flags (
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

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
      if_true_node_id text REFERENCES public.brain_nodes(id) ON DELETE SET NULL,
      if_false_node_id text REFERENCES public.brain_nodes(id) ON DELETE SET NULL,
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      position jsonb
    );
  `);
  const migration = await readFile("supabase/proposals/0028_brain_snapshot_cas_v1.sql", "utf8");
  try {
    await db.exec(migration);
  } catch (error) {
    const pg = error as { code?: string; position?: string | number; detail?: string; where?: string; message?: string };
    const offset = Number(pg.position ?? 0);
    const context = Number.isFinite(offset) && offset > 0
      ? migration.slice(Math.max(0, offset - 160), Math.min(migration.length, offset + 160))
      : migration.slice(-600);
    throw new Error(`Brain CAS proposal failed in PGlite: ${JSON.stringify({
      code: pg.code, position: pg.position, detail: pg.detail, where: pg.where, message: pg.message, context,
    })}`, { cause: error });
  }
}, 30000);

afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec("TRUNCATE public.brain_nodes, public.brains CASCADE");
  await db.exec("TRUNCATE public.brain_sync_receipts");
  await db.exec("TRUNCATE public.brain_sync_state");
});

describe("owner-scoped Brain snapshot CAS v1 (synthetic PostgreSQL)", () => {
  it("creates a private cloud Brain and round-trips allowlisted Brain/Node metadata", async () => {
    const brain = brainSnapshot("brain-1");
    const node = nodeSnapshot("brain-1");
    const saved = await save(alice, 0, op(1), brain, [node]);
    expect(saved.rows[0].result).toMatchObject({
      brainId: "brain-1",
      revision: 1,
      nodeCount: 1,
      replayed: false,
    });

    const state = await revision(alice, "brain-1");
    expect(state.rows[0].result).toEqual({ exists: true, brainId: "brain-1", revision: 1 });

    const detail = await db.query<{ result: { brain: Record<string, unknown>; nodes: Record<string, unknown>[]; sync: { revision: number } } }>(
      "SELECT public.read_brain_detail_v3($1::text,$2::uuid) AS result",
      ["brain-1", alice],
    );
    expect(detail.rows[0].result.brain).toMatchObject({
      id: "brain-1",
      author_id: alice,
      title: "Brain",
      is_public: false,
      is_favorite: true,
      client_metadata: {
        brain_type: "knowledge",
        summary: "Short summary",
        tags: ["physics", "systems"],
        related_brain_ids: ["related-brain"],
        source_refs: [{ type: "url", id: "https://example.com/source", label: "Source" }],
        contributors: [{ name: "Researcher", role: "Analyst" }],
      },
    });
    expect(detail.rows[0].result.brain.client_metadata).not.toHaveProperty("localOwnerId");
    expect(detail.rows[0].result.brain.client_metadata).not.toHaveProperty("isDevelopmentSample");
    expect(detail.rows[0].result.nodes[0]).toMatchObject({
      id: "node-root",
      position: { x: 120, y: 80 },
      attachments: [],
      client_metadata: {
        branch_id: "main",
        skillRef: { skillId: "skill-1", version: "1", title: "Research", steps: [], insertedAt: 1 },
        habitNote: { habitId: "habit-1", summary: "Read one paper" },
      },
    });
    expect(detail.rows[0].result.nodes[0].client_metadata).not.toHaveProperty("localOwnerId");
    expect(detail.rows[0].result.nodes[0].client_metadata).not.toHaveProperty("isDevelopmentSample");
    expect(detail.rows[0].result.sync.revision).toBe(1);
  });

  it("replays the same operation exactly once and rejects operation-ID reuse with changed content", async () => {
    const brain = brainSnapshot("brain-1");
    const nodes = [nodeSnapshot("brain-1")];
    expect((await save(alice, 0, op(2), brain, nodes)).rows[0].result).toMatchObject({ revision: 1, replayed: false });
    expect((await save(alice, 0, op(2), brain, nodes)).rows[0].result).toMatchObject({ revision: 1, replayed: true });

    await expect(save(alice, 0, op(2), brainSnapshot("brain-1", "Changed"), nodes))
      .rejects.toMatchObject({ code: "22023" });

    expect((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM public.brain_sync_receipts")).rows[0].count).toBe(1);
    expect((await db.query<{ title: string }>("SELECT title FROM public.brains WHERE id='brain-1'")).rows[0].title).toBe("Brain");
  });

  it("rejects stale revisions without changing the committed Brain", async () => {
    await save(alice, 0, op(3), brainSnapshot("brain-1"), [nodeSnapshot("brain-1")]);
    await save(alice, 1, op(4), brainSnapshot("brain-1", "Revision two"), [nodeSnapshot("brain-1")]);

    await expect(save(alice, 1, op(5), brainSnapshot("brain-1", "Stale overwrite"), [nodeSnapshot("brain-1")]))
      .rejects.toMatchObject({ code: "40001" });

    expect((await revision(alice, "brain-1")).rows[0].result.revision).toBe(2);
    expect((await db.query<{ title: string }>("SELECT title FROM public.brains WHERE id='brain-1'")).rows[0].title).toBe("Revision two");
    expect((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM public.brain_nodes WHERE brain_id='brain-1'")).rows[0].count).toBe(1);
  });

  it("prevents another account from updating or learning the private Brain revision", async () => {
    await save(alice, 0, op(6), brainSnapshot("brain-1"), [nodeSnapshot("brain-1")]);
    await expect(save(bob, 1, op(7), brainSnapshot("brain-1", "Stolen"), [nodeSnapshot("brain-1")]))
      .rejects.toMatchObject({ code: "42501" });
    await expect(revision(bob, "brain-1")).rejects.toMatchObject({ code: "42501" });

    expect((await db.query("SELECT author_id, title FROM public.brains WHERE id='brain-1'")).rows[0])
      .toEqual({ author_id: alice, title: "Brain" });
  });

  it("rejects cross-Brain node ownership, duplicate IDs and links outside the snapshot", async () => {
    await save(alice, 0, op(8), brainSnapshot("brain-a", "Brain", "shared-node"), [nodeSnapshot("brain-a", "shared-node")]);
    await expect(save(bob, 0, op(9), brainSnapshot("brain-b", "Brain", "shared-node"), [nodeSnapshot("brain-b", "shared-node")]))
      .rejects.toMatchObject({ code: "42501" });
    await expect(save(bob, 0, op(10), brainSnapshot("brain-c", "Brain", null), [
      nodeSnapshot("brain-c", "dupe"),
      nodeSnapshot("brain-c", "dupe"),
    ])).rejects.toMatchObject({ code: "22023" });
    const orphan = nodeSnapshot("brain-d");
    orphan.if_true_node_id = "outside";
    await expect(save(bob, 0, op(11), brainSnapshot("brain-d", "Brain", null), [orphan]))
      .rejects.toMatchObject({ code: "22023" });

    expect((await db.query("SELECT id FROM public.brains ORDER BY id")).rows).toEqual([{ id: "brain-a" }]);
    expect((await db.query("SELECT id, brain_id FROM public.brain_nodes")).rows).toEqual([{ id: "shared-node", brain_id: "brain-a" }]);
  });

  it("refuses inline attachments rather than silently dropping private media", async () => {
    const node = { ...nodeSnapshot("brain-1"), attachments: [{ type: "pdf", name: "private.pdf", data: "data:application/pdf;base64,AA==", size: 1 }] };
    await expect(save(alice, 0, op(12), brainSnapshot("brain-1"), [node]))
      .rejects.toMatchObject({ code: "55000" });
    expect((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM public.brains")).rows[0].count).toBe(0);
  });

  it("backfills existing owner revisions without mutating Brain content", async () => {
    await db.query(
      "INSERT INTO public.brains(id, author_id, title) VALUES ('legacy', $1::uuid, 'Legacy Brain')",
      [alice],
    );
    await db.exec(await readFile("supabase/proposals/0028_brain_snapshot_cas_v1.sql", "utf8"));
    expect((await revision(alice, "legacy")).rows[0].result).toMatchObject({ exists: true, revision: 1 });
    expect((await db.query("SELECT title, client_metadata FROM public.brains WHERE id='legacy'")).rows[0])
      .toEqual({ title: "Legacy Brain", client_metadata: {} });
  });

  it("keeps sync tables private and only the API service role can execute their RPCs", async () => {
    const grants = await db.query<{
      anon_save: boolean; auth_save: boolean; service_save: boolean;
      anon_read: boolean; auth_read: boolean; service_read: boolean;
    }>(`SELECT
      has_function_privilege('anon','public.save_brain_snapshot_v1(uuid,bigint,uuid,jsonb,jsonb)','EXECUTE') AS anon_save,
      has_function_privilege('authenticated','public.save_brain_snapshot_v1(uuid,bigint,uuid,jsonb,jsonb)','EXECUTE') AS auth_save,
      has_function_privilege('service_role','public.save_brain_snapshot_v1(uuid,bigint,uuid,jsonb,jsonb)','EXECUTE') AS service_save,
      has_function_privilege('anon','public.read_brain_sync_state_v1(uuid,text)','EXECUTE') AS anon_read,
      has_function_privilege('authenticated','public.read_brain_sync_state_v1(uuid,text)','EXECUTE') AS auth_read,
      has_function_privilege('service_role','public.read_brain_sync_state_v1(uuid,text)','EXECUTE') AS service_read`);
    expect(grants.rows[0]).toEqual({
      anon_save: false, auth_save: false, service_save: true,
      anon_read: false, auth_read: false, service_read: true,
    });

    await db.exec("SET ROLE service_role");
    try {
      await expect(db.query("SELECT * FROM public.brain_sync_receipts")).rejects.toThrow();
      await expect(save(alice, 0, op(13), brainSnapshot("brain-locked"), [nodeSnapshot("brain-locked")]))
        .resolves.toMatchObject({ rows: [expect.objectContaining({ result: expect.objectContaining({ revision: 1 }) })] });
    } finally {
      await db.exec("RESET ROLE");
    }
  });
});
