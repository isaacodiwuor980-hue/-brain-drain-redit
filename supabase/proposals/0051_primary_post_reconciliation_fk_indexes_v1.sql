-- Recovered on 2026-12-26 from the ledger of the main project (BRAIN DRAIN REDIT), where it was
-- already applied without being committed. Kept here as a record; do not re-run without review.
-- Proposal only: add leading-column indexes for the 4 foreign-key columns
-- introduced by 0058 and 20261213133000 when applied after Primary's earlier
-- 20261213133157_index_missing_fk_columns run (`reemwkxwtchqsjjmtjuh`).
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
      ('mentorship_operations', 'mentorship_id', 'idx_mentorship_operations_mentorship_id_fk'),
      ('tiered_post_votes', 'user_id', 'idx_tiered_post_votes_user_id_fk'),
      ('topic_authority_grants', 'reviewer_id', 'idx_topic_authority_grants_reviewer_id_fk'),
      ('topic_authority_grants', 'topic_id', 'idx_topic_authority_grants_topic_id_fk')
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
