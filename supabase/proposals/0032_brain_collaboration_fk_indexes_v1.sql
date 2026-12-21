-- Proposal only: close the 24 FK-index findings observed on the staging
-- Brain collaboration schema on 2026-12-21.
-- This is intentionally under supabase/proposals, not migrations: no connected
-- database is modified by this file. It is safe to re-run and skips any FK
-- column already covered by a valid leading-column index.
DO $migration$
DECLARE
  item record;
  table_oid oid;
  column_number smallint;
  has_leading_index boolean;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('brain_collaboration_branches', 'base_commit_id', 'idx_brain_collaboration_branches_base_commit_fk'),
      ('brain_collaboration_branches', 'head_commit_id', 'idx_brain_collaboration_branches_head_commit_fk'),
      ('brain_collaboration_branches', 'created_by', 'idx_brain_collaboration_branches_created_by_fk'),
      ('brain_collaboration_branches', 'grant_id', 'idx_brain_collaboration_branches_grant_id_fk'),
      ('brain_collaboration_branches', 'owner_id', 'idx_brain_collaboration_branches_owner_id_fk'),
      ('brain_collaboration_change_requests', 'base_target_commit_id', 'idx_brain_collaboration_change_requests_base_target_commit_fk'),
      ('brain_collaboration_change_requests', 'merged_commit_id', 'idx_brain_collaboration_change_requests_merged_commit_fk'),
      ('brain_collaboration_change_requests', 'reviewed_by', 'idx_brain_collaboration_change_requests_reviewed_by_fk'),
      ('brain_collaboration_change_requests', 'source_branch_id', 'idx_brain_collaboration_change_requests_source_branch_fk'),
      ('brain_collaboration_change_requests', 'source_commit_id', 'idx_brain_collaboration_change_requests_source_commit_fk'),
      ('brain_collaboration_change_requests', 'target_branch_id', 'idx_brain_collaboration_change_requests_target_branch_fk'),
      ('brain_collaboration_commits', 'author_id', 'idx_brain_collaboration_commits_author_fk'),
      ('brain_collaboration_commits', 'brain_id', 'idx_brain_collaboration_commits_brain_fk'),
      ('brain_collaboration_commits', 'committed_by', 'idx_brain_collaboration_commits_committed_by_fk'),
      ('brain_collaboration_commits', 'parent_commit_id', 'idx_brain_collaboration_commits_parent_commit_fk'),
      ('brain_collaboration_events', 'actor_id', 'idx_brain_collaboration_events_actor_fk'),
      ('brain_collaboration_events', 'collaborator_id', 'idx_brain_collaboration_events_collaborator_fk'),
      ('brain_collaboration_events', 'expert_id', 'idx_brain_collaboration_events_expert_fk'),
      ('brain_collaboration_events', 'grant_id', 'idx_brain_collaboration_events_grant_fk'),
      ('brain_collaboration_grants', 'expert_id', 'idx_brain_collaboration_grants_expert_fk'),
      ('brain_collaboration_review_comments', 'author_id', 'idx_brain_collaboration_review_comments_author_fk'),
      ('brain_sync_state', 'owner_id', 'idx_brain_sync_state_owner_fk'),
      ('post_moderation_state', 'decided_by', 'idx_post_moderation_state_decided_by_fk'),
      ('tsrg_domain_evidence_events', 'verified_by', 'idx_tsrg_domain_evidence_events_verified_by_fk')
    ) AS x(table_name, column_name, index_name)
  LOOP
    table_oid := to_regclass(format('public.%I', item.table_name));
    IF table_oid IS NULL THEN CONTINUE; END IF;

    SELECT attnum INTO column_number
    FROM pg_catalog.pg_attribute
    WHERE attrelid = table_oid AND attname = item.column_name
      AND attnum > 0 AND NOT attisdropped;
    IF column_number IS NULL THEN CONTINUE; END IF;

    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_index idx
      WHERE idx.indrelid = table_oid
        AND idx.indisvalid AND idx.indisready
        AND idx.indkey[0] = column_number
    ) INTO has_leading_index;

    IF NOT has_leading_index THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (%I)',
        item.index_name, item.table_name, item.column_name
      );
    END IF;
  END LOOP;
END
$migration$;
