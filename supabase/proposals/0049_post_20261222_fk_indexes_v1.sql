-- Proposal only: add leading-column indexes for the 12 remaining foreign-key
-- columns introduced across the post-2026-12-22 migrations on staging
-- (comment voting, Circle governance/bans, and Mutual Match handshakes).
-- Safe to replay and skips any column already covered by a valid leading index.
DO $migration$
DECLARE
  item record;
  table_oid oid;
  column_number smallint;
  has_leading_index boolean;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('comment_vote_operations', 'comment_id', 'idx_comment_vote_operations_comment_id_fk'),
      ('comment_vote_revisions', 'comment_id', 'idx_comment_vote_revisions_comment_id_fk'),
      ('comment_votes', 'user_id', 'idx_comment_votes_user_id_fk'),
      ('community_admin_assignments', 'assigned_by', 'idx_community_admin_assignments_assigned_by_fk'),
      ('community_admin_assignments', 'revoked_by', 'idx_community_admin_assignments_revoked_by_fk'),
      ('community_admin_assignments', 'user_id', 'idx_community_admin_assignments_user_id_fk'),
      ('community_admin_audit', 'actor_id', 'idx_community_admin_audit_actor_id_fk'),
      ('community_admin_audit', 'target_user_id', 'idx_community_admin_audit_target_user_id_fk'),
      ('community_admin_qualifications', 'user_id', 'idx_community_admin_qualifications_user_id_fk'),
      ('community_admin_qualifications', 'verified_by', 'idx_community_admin_qualifications_verified_by_fk'),
      ('community_member_bans', 'revoked_by', 'idx_community_member_bans_revoked_by_fk'),
      ('mutual_handshakes', 'initiated_by', 'idx_mutual_handshakes_initiated_by_fk')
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
