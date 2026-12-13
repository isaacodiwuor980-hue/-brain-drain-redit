import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

let db: PGlite;
const owner = "00000000-0000-4000-8000-000000000011";
const contributor = "00000000-0000-4000-8000-000000000012";
const stranger = "00000000-0000-4000-8000-000000000013";
const expertId = "20000000-0000-4000-8000-000000000011";
const ownerExpertId = "20000000-0000-4000-8000-000000000012";
const reviewer = "00000000-0000-4000-8000-000000000014";
const reviewerExpertId = "20000000-0000-4000-8000-000000000014";
const brainId = "brain-collaboration-git-1";
const rootNodeId = "brain-collaboration-root";

const operation = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    INSERT INTO auth.users(id) VALUES ('${owner}'), ('${contributor}'), ('${stranger}'), ('${reviewer}');

    CREATE TABLE public.experts (
      id uuid PRIMARY KEY,
      user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      display_name text NOT NULL,
      expertise text NOT NULL,
      credential_status text NOT NULL,
      is_public boolean NOT NULL DEFAULT false
    );
    INSERT INTO public.experts(id,user_id,display_name,expertise,credential_status,is_public)
      VALUES
        ('${expertId}','${contributor}','Contributor Expert','Systems','verified',true),
        ('${ownerExpertId}','${owner}','Owner Expert','Research','verified',true),
        ('${reviewerExpertId}','${reviewer}','Review Expert','Research','verified',true);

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
      node_type text NOT NULL CHECK (node_type IN ('question','outcome')),
      question_text text,
      result_text text,
      next_steps text,
      if_true_node_id text REFERENCES public.brain_nodes(id) ON DELETE SET NULL,
      if_false_node_id text REFERENCES public.brain_nodes(id) ON DELETE SET NULL,
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      position jsonb
    );
    CREATE TABLE public.server_feature_flags (
      name text PRIMARY KEY,
      enabled boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await db.exec(await readFile("supabase/proposals/0028_brain_snapshot_cas_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/proposals/brain_collaboration_access_v1.sql", "utf8"));
  await db.exec(await readFile("supabase/proposals/brain_collaboration_git_v1.sql", "utf8"));
});

beforeEach(async () => {
  await db.exec(`
    TRUNCATE public.brain_collaboration_git_receipts,
      public.brain_collaboration_review_comments,
      public.brain_collaboration_change_requests,
      public.brain_collaboration_commits,
      public.brain_collaboration_branches,
      public.brain_collaboration_operation_receipts,
      public.brain_collaboration_events,
      public.brain_collaboration_grants CASCADE;
    DELETE FROM public.brain_nodes;
    DELETE FROM public.brains;
    INSERT INTO public.brains(id,author_id,title,category,description,root_node_id,client_metadata)
      VALUES (
        '${brainId}','${owner}','Original Brain','Research','A shared test Brain','${rootNodeId}',
        '{"brain_type":"knowledge","summary":"Owner-only summary","tags":["research"],"related_brain_ids":["related-brain"],"source_refs":[{"type":"url","id":"https://example.com","label":"Primary source"}],"contributors":[{"name":"Owner","role":"Author"}]}'::jsonb
      );
    -- The CAS proposal's backfill runs before these per-test fixture Brains
    -- are inserted. Seed the same owner/revision state that an existing cloud
    -- Brain receives during migration so merge-path tests exercise a valid
    -- initialized repository rather than an impossible post-migration state.
    INSERT INTO public.brain_sync_state(brain_id, owner_id, revision)
      VALUES ('brain-collaboration-git-1', '00000000-0000-4000-8000-000000000011', 1)
      ON CONFLICT (brain_id) DO UPDATE SET owner_id=EXCLUDED.owner_id, revision=EXCLUDED.revision;
    INSERT INTO public.brain_nodes(id,brain_id,node_type,question_text,if_true_node_id,attachments,position,client_metadata)
      VALUES (
        '${rootNodeId}','${brainId}','question','Original question',NULL,
        '[{"private":"owner-only"}]'::jsonb,'{"x":10,"y":20}'::jsonb,
        '{"branch_id":"main","skillRef":{"skillId":"skill-1","title":"Systems"},"habitNote":{"habitId":"habit-1","summary":"Review daily"}}'::jsonb
      );
  `);
});

afterAll(async () => { await db.close(); });

async function asService<T>(query: string, params: unknown[] = []) {
  await db.exec("SET ROLE service_role");
  try { return await db.query<T>(query, params); }
  finally { await db.exec("RESET ROLE"); }
}

async function asOwner<T>(query: string, params: unknown[] = []) {
  // The proposal revokes direct table access from service_role as well as
  // browser roles. Test assertions that inspect protected internals run under
  // the database owner, not by weakening the production grants.
  await db.exec("SET ROLE postgres");
  try { return await db.query<T>(query, params); }
  finally { await db.exec("RESET ROLE"); }
}

async function grantContributor() {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_set_grant_v1($1::uuid,$2::text,$3::uuid,$4::text,NULL,$5::uuid) AS result",
    [owner, brainId, expertId, "contribute", operation(1)],
  );
}

async function grantAccess(expert: string, permission: string, op: number) {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_set_grant_v1($1::uuid,$2::text,$3::uuid,$4::text,NULL,$5::uuid) AS result",
    [owner, brainId, expert, permission, operation(op)],
  );
}

async function initRepository() {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_init_repository_v1($1::uuid,$2::text,$3::uuid) AS result",
    [owner, brainId, operation(2)],
  );
}

async function syncMain(operationId = operation(40)) {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_sync_main_snapshot_v1($1::uuid,$2::text,$3::uuid) AS result",
    [owner, brainId, operationId],
  );
}

async function createContributorBranch(name = "expert/analysis") {
  await grantContributor();
  await initRepository();
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_create_branch_v1($1::uuid,$2::text,$3::text,$4::uuid) AS result",
    [contributor, brainId, name, operation(3)],
  );
}

function changedSnapshot(question = "Expert's improved question", addOutcome = true) {
  return {
    brain: {
      id: brainId,
      title: "Improved Brain",
      category: "Research",
      description: "Improved with expert feedback",
      root_node_id: rootNodeId,
    },
    nodes: [
      {
        id: rootNodeId,
        brain_id: brainId,
        node_type: "question",
        question_text: question,
        result_text: null,
        next_steps: "Test the proposed path",
        if_true_node_id: addOutcome ? "expert-outcome" : null,
        if_false_node_id: null,
        attachments: [{ private: "must-not-enter-shared-commit" }],
        position: { x: 10, y: 20 },
      },
      ...(addOutcome ? [{
        id: "expert-outcome",
        brain_id: brainId,
        node_type: "outcome",
        question_text: null,
        result_text: "A candidate outcome",
        next_steps: null,
        if_true_node_id: null,
        if_false_node_id: null,
        position: { x: 10, y: 120 },
      }] : []),
    ],
  };
}

async function appendCommit(branchId: string, headCommitId: string, snapshot = changedSnapshot(), op = operation(4)) {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_append_commit_v1($1::uuid,$2::text,$3::uuid,$4::uuid,$5::text,$6::jsonb,$7::uuid) AS result",
    [contributor, brainId, branchId, headCommitId, "Improve reasoning and evidence", snapshot, op],
  );
}

async function openRequest(branchId: string) {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_open_change_request_v1($1::uuid,$2::text,$3::uuid,$4::text,$5::text,$6::uuid) AS result",
    [contributor, brainId, branchId, "Improve the reasoning", "Add an outcome and clarify the question.", operation(5)],
  );
}

async function resubmitRequest(changeRequestId: string, operationId = operation(31)) {
  return asService<{ result: Record<string, unknown> }>(
    "SELECT public.brain_collaboration_resubmit_change_request_v1($1::uuid,$2::uuid,$3::text,$4::text,$5::uuid) AS result",
    [contributor, changeRequestId, "Revised Brain reasoning", "Addressed the owner's requested changes.", operationId],
  );
}

describe("Brain collaboration Git workflow (synthetic PostgreSQL)", () => {
  it("initializes one owner-controlled main branch from the live Brain and replays idempotently", async () => {
    const first = await initRepository();
    const replay = await initRepository();
    expect(first.rows[0].result).toMatchObject({ replayed: false });
    expect(replay.rows[0].result).toMatchObject({
      branchId: first.rows[0].result.branchId,
      commitId: first.rows[0].result.commitId,
      replayed: true,
    });
    const main = await asOwner<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.brain_collaboration_branches WHERE brain_id=$1 AND is_main",
      [brainId],
    );
    expect(main.rows[0].count).toBe(1);
    const commit = await asOwner<{ snapshot: Record<string, unknown> }>(
      "SELECT snapshot FROM public.brain_collaboration_commits WHERE id=$1::uuid",
      [first.rows[0].result.commitId],
    );
    expect(commit.rows[0].snapshot).toMatchObject({
      brain: {
        id: brainId,
        title: "Original Brain",
        brain_type: "knowledge",
        summary: "Owner-only summary",
        tags: ["research"],
        related_brain_ids: ["related-brain"],
        source_refs: [{ type: "url", id: "https://example.com", label: "Primary source" }],
        contributors: [{ name: "Owner", role: "Author" }],
      },
      nodes: [{
        id: rootNodeId,
        position: { x: 10, y: 20 },
        branch_id: "main",
        skillRef: { skillId: "skill-1", title: "Systems" },
        habitNote: { habitId: "habit-1", summary: "Review daily" },
      }],
    });
    expect(JSON.stringify(commit.rows[0].snapshot)).not.toContain("attachments");
    expect(JSON.stringify(commit.rows[0].snapshot)).not.toContain("owner-only");
  });

  it("returns unchanged for the current owner snapshot and replays that exact result", async () => {
    const initialized = await initRepository();
    const unchanged = await syncMain(operation(40));
    expect(unchanged.rows[0].result).toMatchObject({
      status: "unchanged",
      brainId,
      branchId: initialized.rows[0].result.branchId,
      commitId: initialized.rows[0].result.commitId,
      conflictedRequests: 0,
      replayed: false,
    });

    // Replaying the same operation is stable even if the canonical Brain has
    // since moved; it must not apply a second sync or conflict new proposals.
    await asOwner(
      "UPDATE public.brains SET title='Later owner edit' WHERE id=$1",
      [brainId],
    );
    const replay = await syncMain(operation(40));
    expect(replay.rows[0].result).toMatchObject({
      status: "unchanged",
      commitId: initialized.rows[0].result.commitId,
      replayed: true,
    });
    const main = await asOwner<{ head_commit_id: string }>(
      "SELECT head_commit_id FROM public.brain_collaboration_branches WHERE brain_id=$1 AND is_main",
      [brainId],
    );
    expect(main.rows[0].head_commit_id).toBe(initialized.rows[0].result.commitId);
  });

  it("appends an owner main commit and conflicts older proposals after a canonical Brain edit", async () => {
    await initRepository();
    const contributorBranch = await createContributorBranch();
    const branchId = contributorBranch.rows[0].result.branchId as string;
    const head = contributorBranch.rows[0].result.headCommitId as string;
    await appendCommit(branchId, head);
    const request = await openRequest(branchId);
    const changeRequestId = request.rows[0].result.changeRequestId as string;

    const previousMain = await asOwner<{ id: string; head_commit_id: string }>(
      "SELECT id, head_commit_id FROM public.brain_collaboration_branches WHERE brain_id=$1 AND is_main",
      [brainId],
    );
    await asOwner(
      "UPDATE public.brains SET title='Owner revised the Brain', client_metadata=jsonb_set(client_metadata,'{summary}','\"New owner summary\"'::jsonb) WHERE id=$1",
      [brainId],
    );
    await asOwner(
      "UPDATE public.brain_nodes SET question_text='Owner revised the core question' WHERE id=$1 AND brain_id=$2",
      [rootNodeId, brainId],
    );

    const synced = await syncMain(operation(41));
    expect(synced.rows[0].result).toMatchObject({
      status: "updated",
      brainId,
      branchId: previousMain.rows[0].id,
      previousCommitId: previousMain.rows[0].head_commit_id,
      conflictedRequests: 1,
      replayed: false,
    });

    const state = await asOwner<{ head_commit_id: string }>(
      "SELECT head_commit_id FROM public.brain_collaboration_branches WHERE brain_id=$1 AND is_main",
      [brainId],
    );
    expect(state.rows[0].head_commit_id).toBe(synced.rows[0].result.commitId);
    const [commit, requestState] = await Promise.all([
      asOwner<{ snapshot: Record<string, unknown> }>(
        "SELECT snapshot FROM public.brain_collaboration_commits WHERE id=$1::uuid",
        [synced.rows[0].result.commitId],
      ),
      asOwner<{ status: string }>(
        "SELECT status FROM public.brain_collaboration_change_requests WHERE id=$1::uuid",
        [changeRequestId],
      ),
    ]);
    expect(commit.rows[0].snapshot).toMatchObject({
      brain: { title: "Owner revised the Brain", summary: "New owner summary" },
      nodes: [{ id: rootNodeId, question_text: "Owner revised the core question" }],
    });
    expect(requestState.rows[0].status).toBe("conflicted");

    const mainCount = await asOwner<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.brain_collaboration_commits WHERE branch_id=$1::uuid",
      [previousMain.rows[0].id],
    );
    expect(mainCount.rows[0].count).toBe(2);
  });

  it("rejects non-owner main synchronization and refuses sync before repository initialization", async () => {
    await expect(asService(
      "SELECT public.brain_collaboration_sync_main_snapshot_v1($1::uuid,$2::text,$3::uuid)",
      [contributor, brainId, operation(42)],
    )).rejects.toMatchObject({ code: "42501" });

    await expect(syncMain(operation(43))).rejects.toMatchObject({ code: "55000" });
    const commits = await asOwner<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.brain_collaboration_commits WHERE brain_id=$1",
      [brainId],
    );
    expect(commits.rows[0].count).toBe(0);
  });

  it("requires contribute permission and forks from the current main commit", async () => {
    await expect(asService(
      "SELECT public.brain_collaboration_create_branch_v1($1::uuid,$2::text,'bad',$3::uuid)",
      [stranger, brainId, operation(6)],
    )).rejects.toMatchObject({ code: "42501" });

    const result = await createContributorBranch();
    const branchId = result.rows[0].result.branchId;
    const main = await asOwner<{ head_commit_id: string }>(
      "SELECT head_commit_id FROM public.brain_collaboration_branches WHERE brain_id=$1 AND is_main",
      [brainId],
    );
    expect(result.rows[0].result).toMatchObject({
      brainId,
      name: "expert/analysis",
      baseCommitId: main.rows[0].head_commit_id,
      headCommitId: main.rows[0].head_commit_id,
    });
    expect(branchId).toBeTruthy();
  });

  it("rejects duplicate branch names and retries without creating duplicate branches", async () => {
    await createContributorBranch();
    await expect(asService(
      "SELECT public.brain_collaboration_create_branch_v1($1::uuid,$2::text,'expert/analysis',$3::uuid)",
      [contributor, brainId, operation(7)],
    )).rejects.toMatchObject({ code: "23505" });
    const count = await asOwner<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.brain_collaboration_branches WHERE brain_id=$1 AND is_main=false",
      [brainId],
    );
    expect(count.rows[0].count).toBe(1);
  });

  it("validates node IDs, graph edges and node types before committing", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    const head = branchResult.rows[0].result.headCommitId as string;
    const invalid = changedSnapshot();
    invalid.nodes[0].if_true_node_id = "missing-node";
    await expect(appendCommit(branchId, head, invalid)).rejects.toMatchObject({ code: "22023" });
    const invalidType = changedSnapshot();
    (invalidType.nodes[1] as { node_type: string }).node_type = "unsupported";
    await expect(appendCommit(branchId, head, invalidType)).rejects.toMatchObject({ code: "22023" });
    const invalidBrain = changedSnapshot();
    invalidBrain.brain.id = "some-other-brain";
    await expect(appendCommit(branchId, head, invalidBrain)).rejects.toMatchObject({ code: "22023" });
  });

  it("lists only branches allowed by the active Brain collaboration grant", async () => {
    const branchResult = await createContributorBranch();
    const contributorBranchId = branchResult.rows[0].result.branchId as string;

    const ownerList = await asService<{ result: Array<Record<string, unknown>> }>(
      "SELECT public.brain_collaboration_list_branches_v1($1::uuid,$2::text) AS result",
      [owner, brainId],
    );
    expect(ownerList.rows[0].result).toHaveLength(2);
    expect(ownerList.rows[0].result.some((item) => item.id === contributorBranchId)).toBe(true);

    const contributorList = await asService<{ result: Array<Record<string, unknown>> }>(
      "SELECT public.brain_collaboration_list_branches_v1($1::uuid,$2::text) AS result",
      [contributor, brainId],
    );
    expect(contributorList.rows[0].result).toHaveLength(2);
    expect(contributorList.rows[0].result.every((item) => item.isMain === true || item.id === contributorBranchId)).toBe(true);

    await grantAccess(reviewerExpertId, "view", 19);
    const viewerList = await asService<{ result: Array<Record<string, unknown>> }>(
      "SELECT public.brain_collaboration_list_branches_v1($1::uuid,$2::text) AS result",
      [reviewer, brainId],
    );
    expect(viewerList.rows[0].result).toHaveLength(1);
    expect(viewerList.rows[0].result[0].isMain).toBe(true);
  });

  it("does not allow an empty contributor branch to open a change request", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    await expect(openRequest(branchId)).rejects.toMatchObject({ code: "55000" });
    const requests = await asOwner<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.brain_collaboration_change_requests WHERE brain_id=$1",
      [brainId],
    );
    expect(requests.rows[0].count).toBe(0);
  });

  it("appends immutable contributor commits and opens an owner-reviewable change request", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    const initialHead = branchResult.rows[0].result.headCommitId as string;
    const commitResult = await appendCommit(branchId, initialHead);
    expect(commitResult.rows[0].result).toMatchObject({ status: "committed", branchId });
    const commitId = commitResult.rows[0].result.commitId as string;
    expect(commitId).toBeTruthy();

    const replay = await appendCommit(branchId, initialHead, changedSnapshot(), operation(4));
    expect(replay.rows[0].result).toMatchObject({ status: "committed", commitId, replayed: true });

    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;
    expect(request.rows[0].result).toMatchObject({ status: "open" });

    const stored = await asOwner<{ snapshot: Record<string, unknown> }>(
      "SELECT snapshot FROM public.brain_collaboration_commits WHERE id=$1::uuid",
      [commitId],
    );
    expect(JSON.stringify(stored.rows[0].snapshot)).not.toContain("must-not-enter-shared-commit");
    expect(stored.rows[0].snapshot).toMatchObject({
      nodes: expect.arrayContaining([
        expect.objectContaining({ id: rootNodeId, question_text: "Expert's improved question" }),
      ]),
    });

    const requestRow = await asOwner<{ status: string; source_commit_id: string }>(
      "SELECT status, source_commit_id FROM public.brain_collaboration_change_requests WHERE id=$1::uuid",
      [requestId],
    );
    expect(requestRow.rows[0]).toEqual({ status: "open", source_commit_id: commitId });
  });

  it("adds contextual review comments, but only authorized collaborators or the owner can comment", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    const commit = await appendCommit(branchId, branchResult.rows[0].result.headCommitId as string);
    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;
    const comment = await asService<{ result: Record<string, unknown> }>(
      "SELECT public.brain_collaboration_review_comment_v1($1::uuid,$2::uuid,$3::text,$4::text,$5::uuid) AS result",
      [owner, requestId, rootNodeId, "Please add the supporting evidence.", operation(8)],
    );
    expect(comment.rows[0].result).toMatchObject({ changeRequestId: requestId, replayed: false });
    await expect(asService(
      "SELECT public.brain_collaboration_review_comment_v1($1::uuid,$2::uuid,NULL,'unauthorized',$3::uuid)",
      [stranger, requestId, operation(9)],
    )).rejects.toMatchObject({ code: "42501" });
    expect(commit.rows[0].result.status).toBe("committed");
  });

  it("resubmits requested changes on the same proposal after a new contributor commit", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    const firstCommit = await appendCommit(branchId, branchResult.rows[0].result.headCommitId as string);
    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;

    const requested = await asService<{ result: Record<string, unknown> }>(
      "SELECT public.brain_collaboration_review_change_request_v1($1::uuid,$2::uuid,'changes_requested',$3::uuid) AS result",
      [owner, requestId, operation(29)],
    );
    expect(requested.rows[0].result).toMatchObject({ status: "changes_requested" });

    const revision = await appendCommit(
      branchId,
      firstCommit.rows[0].result.commitId as string,
      changedSnapshot("Revised after owner feedback"),
      operation(30),
    );
    const resubmitted = await resubmitRequest(requestId);
    expect(resubmitted.rows[0].result).toMatchObject({
      status: "open",
      changeRequestId: requestId,
      sourceCommitId: revision.rows[0].result.commitId,
      replayed: false,
    });

    const replay = await resubmitRequest(requestId);
    expect(replay.rows[0].result).toMatchObject({
      status: "open",
      changeRequestId: requestId,
      sourceCommitId: revision.rows[0].result.commitId,
      replayed: true,
    });

    const stored = await asOwner<{ id: string; status: string; source_commit_id: string; title: string }>(
      "SELECT id, status, source_commit_id, title FROM public.brain_collaboration_change_requests WHERE id=$1::uuid",
      [requestId],
    );
    expect(stored.rows[0]).toEqual({
      id: requestId,
      status: "open",
      source_commit_id: revision.rows[0].result.commitId,
      title: "Revised Brain reasoning",
    });
    const count = await asOwner<{ count: number }>(
      "SELECT count(*)::int AS count FROM public.brain_collaboration_change_requests WHERE brain_id=$1",
      [brainId],
    );
    expect(count.rows[0].count).toBe(1);
  });

  it("requires a new contributor commit before resubmission", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    await appendCommit(branchId, branchResult.rows[0].result.headCommitId as string);
    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;
    await asService(
      "SELECT public.brain_collaboration_review_change_request_v1($1::uuid,$2::uuid,'changes_requested',$3::uuid)",
      [owner, requestId, operation(32)],
    );

    await expect(resubmitRequest(requestId, operation(33))).rejects.toMatchObject({ code: "55000" });
    const stored = await asOwner<{ status: string }>(
      "SELECT status FROM public.brain_collaboration_change_requests WHERE id=$1::uuid",
      [requestId],
    );
    expect(stored.rows[0].status).toBe("changes_requested");
  });

  it("conflicts a resubmission when main moved after the proposal's original base", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    const firstCommit = await appendCommit(branchId, branchResult.rows[0].result.headCommitId as string);
    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;
    await asService(
      "SELECT public.brain_collaboration_review_change_request_v1($1::uuid,$2::uuid,'changes_requested',$3::uuid)",
      [owner, requestId, operation(34)],
    );

    const main = await asOwner<{ id: string; head_commit_id: string }>(
      "SELECT id, head_commit_id FROM public.brain_collaboration_branches WHERE brain_id=$1 AND is_main",
      [brainId],
    );
    const ownerSnapshot = {
      brain: { id: brainId, title: "Owner advanced main", category: "Research", description: "New owner baseline", root_node_id: rootNodeId },
      nodes: [{ id: rootNodeId, brain_id: brainId, node_type: "question", question_text: "New owner-approved question", if_true_node_id: null, if_false_node_id: null, position: { x: 10, y: 20 } }],
    };
    const ownerCommitId = operation(35);
    await asOwner(
      "INSERT INTO public.brain_collaboration_commits (id, brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot) VALUES ($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid,$5::uuid,$6,$7::jsonb)",
      [ownerCommitId, brainId, main.rows[0].id, main.rows[0].head_commit_id, owner, "Owner advances main", JSON.stringify(ownerSnapshot)],
    );
    await asOwner(
      "UPDATE public.brain_collaboration_branches SET head_commit_id=$1::uuid WHERE id=$2::uuid",
      [ownerCommitId, main.rows[0].id],
    );

    const revision = await appendCommit(
      branchId,
      firstCommit.rows[0].result.commitId as string,
      changedSnapshot("Contributor revision on older base"),
      operation(36),
    );
    const result = await resubmitRequest(requestId, operation(37));
    expect(result.rows[0].result).toMatchObject({
      status: "conflicted",
      changeRequestId: requestId,
      expectedTargetCommitId: main.rows[0].head_commit_id,
      currentTargetCommitId: ownerCommitId,
      replayed: false,
    });
    const stored = await asOwner<{ status: string; source_commit_id: string }>(
      "SELECT status, source_commit_id FROM public.brain_collaboration_change_requests WHERE id=$1::uuid",
      [requestId],
    );
    expect(stored.rows[0]).toEqual({ status: "conflicted", source_commit_id: firstCommit.rows[0].result.commitId });
    expect(revision.rows[0].result.status).toBe("committed");
  });

  it("allows the owner to request changes or reject, but not a contributor to decide their own review", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    await appendCommit(branchId, branchResult.rows[0].result.headCommitId as string);
    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;
    await expect(asService(
      "SELECT public.brain_collaboration_review_change_request_v1($1::uuid,$2::uuid,'rejected',$3::uuid)",
      [contributor, requestId, operation(10)],
    )).rejects.toMatchObject({ code: "42501" });
    const decision = await asService<{ result: Record<string, unknown> }>(
      "SELECT public.brain_collaboration_review_change_request_v1($1::uuid,$2::uuid,'changes_requested',$3::uuid) AS result",
      [owner, requestId, operation(11)],
    );
    expect(decision.rows[0].result).toMatchObject({ status: "changes_requested" });
  });

  it("merges only when the target main head is unchanged and preserves existing private attachments", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    const commit = await appendCommit(branchId, branchResult.rows[0].result.headCommitId as string);
    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;

    const merged = await asService<{ result: Record<string, unknown> }>(
      "SELECT public.brain_collaboration_merge_change_request_v1($1::uuid,$2::uuid,$3::uuid) AS result",
      [owner, requestId, operation(12)],
    );
    expect(merged.rows[0].result).toMatchObject({ status: "merged", changeRequestId: requestId });
    const canonical = await asOwner<{ title: string; root_node_id: string }>(
      "SELECT title, root_node_id FROM public.brains WHERE id=$1",
      [brainId],
    );
    expect(canonical.rows[0]).toEqual({ title: "Improved Brain", root_node_id: rootNodeId });
    const nodes = await asOwner<{ id: string; question_text: string; attachments: unknown; if_true_node_id: string | null }>(
      "SELECT id, question_text, attachments, if_true_node_id FROM public.brain_nodes WHERE brain_id=$1 ORDER BY id",
      [brainId],
    );
    expect(nodes.rows).toHaveLength(2);
    expect(nodes.rows.find(node => node.id === rootNodeId)).toMatchObject({
      question_text: "Expert's improved question",
      attachments: [{ private: "owner-only" }],
      if_true_node_id: "expert-outcome",
    });
    expect(commit.rows[0].result.status).toBe("committed");
  });

  it("marks a stale change request conflicted instead of overwriting a newer main commit", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    await appendCommit(branchId, branchResult.rows[0].result.headCommitId as string);
    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;
    const main = await asOwner<{ id: string; head_commit_id: string }>(
      "SELECT id, head_commit_id FROM public.brain_collaboration_branches WHERE brain_id=$1 AND is_main",
      [brainId],
    );
    const changedMainSnapshot = {
      brain: { id: brainId, title: "Owner updated main", category: "Research", description: "Owner change", root_node_id: rootNodeId },
      nodes: [{ id: rootNodeId, brain_id: brainId, node_type: "question", question_text: "Owner's new question", if_true_node_id: null, if_false_node_id: null, position: { x: 10, y: 20 } }],
    };
    // Model a previously approved owner-side main update. A main commit alone
    // does not apply the canonical snapshot; the merge path updates both the
    // repository head and live Brain in one transaction. This setup represents
    // that already-completed transaction before the stale contributor merges.
    const ownerCommitId = operation(13);
    await asOwner(
      "INSERT INTO public.brain_collaboration_commits (id, brain_id, branch_id, parent_commit_id, author_id, committed_by, message, snapshot) VALUES ($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid,$5::uuid,$6,$7::jsonb)",
      [ownerCommitId, brainId, main.rows[0].id, main.rows[0].head_commit_id, owner, "Owner main update", JSON.stringify(changedMainSnapshot)],
    );
    await asOwner(
      "UPDATE public.brain_collaboration_branches SET head_commit_id=$1::uuid, updated_at=now() WHERE id=$2::uuid AND is_main",
      [ownerCommitId, main.rows[0].id],
    );
    await asOwner(
      "UPDATE public.brains SET title=$1, description=$2, updated_at=now() WHERE id=$3",
      ["Owner updated main", "Owner change", brainId],
    );
    await asOwner(
      "UPDATE public.brain_nodes SET question_text=$1 WHERE id=$2 AND brain_id=$3",
      ["Owner's new question", rootNodeId, brainId],
    );
    const result = await asService<{ result: Record<string, unknown> }>(
      "SELECT public.brain_collaboration_merge_change_request_v1($1::uuid,$2::uuid,$3::uuid) AS result",
      [owner, requestId, operation(14)],
    );
    expect(result.rows[0].result).toMatchObject({ status: "conflicted", changeRequestId: requestId });
    const brain = await asOwner<{ title: string }>("SELECT title FROM public.brains WHERE id=$1", [brainId]);
    expect(brain.rows[0].title).toBe("Owner updated main");
    const requestRow = await asOwner<{ status: string }>(
      "SELECT status FROM public.brain_collaboration_change_requests WHERE id=$1::uuid",
      [requestId],
    );
    expect(requestRow.rows[0].status).toBe("conflicted");
  });

  it("revocation blocks subsequent branch, change-request and review access", async () => {
    const branchResult = await createContributorBranch();
    const branchId = branchResult.rows[0].result.branchId as string;
    const head = branchResult.rows[0].result.headCommitId as string;
    await appendCommit(branchId, head, changedSnapshot(), operation(15));
    const request = await openRequest(branchId);
    const requestId = request.rows[0].result.changeRequestId as string;

    const grants = await asService<{ result: Array<Record<string, unknown>> }>(
      "SELECT public.brain_collaboration_list_grants_v1($1::uuid,$2::text) AS result",
      [owner, brainId],
    );
    const grantId = grants.rows[0].result[0].id as string;
    await asService(
      "SELECT public.brain_collaboration_revoke_grant_v1($1::uuid,$2::text,$3::uuid,$4::uuid)",
      [owner, brainId, grantId, operation(16)],
    );

    await expect(appendCommit(branchId, head, changedSnapshot(), operation(17))).rejects.toMatchObject({ code: "42501" });
    await expect(asService(
      "SELECT public.brain_collaboration_list_change_requests_v1($1::uuid,$2::text)",
      [contributor, brainId],
    )).rejects.toMatchObject({ code: "42501" });
    await expect(asService(
      "SELECT public.brain_collaboration_get_change_request_v1($1::uuid,$2::uuid)",
      [contributor, requestId],
    )).rejects.toMatchObject({ code: "42501" });
    await expect(asService(
      "SELECT public.brain_collaboration_list_branches_v1($1::uuid,$2::text)",
      [contributor, brainId],
    )).rejects.toMatchObject({ code: "42501" });
    await expect(asService(
      "SELECT public.brain_collaboration_read_branch_v1($1::uuid,$2::text,$3::uuid)",
      [contributor, brainId, branchId],
    )).rejects.toMatchObject({ code: "42501" });
    await expect(asService(
      "SELECT public.brain_collaboration_review_comment_v1($1::uuid,$2::uuid,NULL,'after revocation',$3::uuid)",
      [contributor, requestId, operation(18)],
    )).rejects.toMatchObject({ code: "42501" });
  });

  it("keeps collaboration tables and Git RPCs unavailable to browser roles", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await expect(db.query("SELECT * FROM public.brain_collaboration_commits")).rejects.toThrow();
        await expect(db.query(
          "SELECT public.brain_collaboration_init_repository_v1($1::uuid,$2::text,$3::uuid)",
          [owner, brainId, operation(17)],
        )).rejects.toThrow();
      } finally { await db.exec("RESET ROLE"); }
    }
    await db.exec("SET ROLE service_role");
    try {
      await expect(db.query("SELECT * FROM public.brain_collaboration_commits")).rejects.toThrow();
    } finally { await db.exec("RESET ROLE"); }
  });
});
