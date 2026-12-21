import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

const proposal = await readFile("supabase/proposals/0032_brain_collaboration_fk_indexes_v1.sql", "utf8");

describe("Brain collaboration foreign-key index proposal", () => {
  it("adds all 24 staging-observed missing FK indexes and is safe to replay", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE public.brain_collaboration_branches (
          base_commit_id uuid, head_commit_id uuid, created_by uuid, grant_id uuid, owner_id uuid
        );
        CREATE TABLE public.brain_collaboration_change_requests (
          base_target_commit_id uuid, merged_commit_id uuid, reviewed_by uuid,
          source_branch_id uuid, source_commit_id uuid, target_branch_id uuid
        );
        CREATE TABLE public.brain_collaboration_commits (
          author_id uuid, brain_id uuid, committed_by uuid, parent_commit_id uuid
        );
        CREATE TABLE public.brain_collaboration_events (
          actor_id uuid, collaborator_id uuid, expert_id uuid, grant_id uuid
        );
        CREATE TABLE public.brain_collaboration_grants (expert_id uuid);
        CREATE TABLE public.brain_collaboration_review_comments (author_id uuid);
        CREATE TABLE public.brain_sync_state (owner_id uuid);
        CREATE TABLE public.post_moderation_state (decided_by uuid);
        CREATE TABLE public.tsrg_domain_evidence_events (verified_by uuid);
      `);
      await db.exec(proposal);
      await db.exec(proposal);
      const result = await db.query<{ indexname: string }>(`
        SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public'
          AND (
            indexname LIKE 'idx_brain_collaboration_%_fk'
            OR indexname IN (
              'idx_brain_sync_state_owner_fk',
              'idx_post_moderation_state_decided_by_fk',
              'idx_tsrg_domain_evidence_events_verified_by_fk'
            )
          )
        ORDER BY indexname
      `);
      expect(result.rows).toHaveLength(24);
      expect(new Set(result.rows.map((row) => row.indexname)).size).toBe(24);
    } finally {
      await db.close();
    }
  });
});
