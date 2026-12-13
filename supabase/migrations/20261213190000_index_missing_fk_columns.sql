-- Add a leading-column index for any observed unindexed foreign key.
-- Skip absent legacy/newer-schema tables and preserve any valid existing
-- leading-column index. No rows, constraints or privileges are changed.
DO $migration$
DECLARE
  item record;
  table_oid oid;
  column_number smallint;
  has_leading_index boolean;
BEGIN
  FOR item IN
    SELECT * FROM (VALUES
      ('experts', 'reviewed_by', 'idx_experts_reviewed_by_fk'),
      ('mentors', 'topic_id', 'idx_mentors_topic_id_fk'),
      ('recall_events', 'topic_id', 'idx_recall_events_topic_id_fk'),
      ('communities', 'created_by', 'idx_communities_created_by_fk'),
      ('habits', 'reviewer_id', 'idx_habits_reviewer_id_fk'),
      ('mentorship_operations', 'mentorship_id', 'idx_mentorship_operations_mentorship_id_fk')
    ) AS x(table_name, column_name, index_name)
  LOOP
    table_oid := to_regclass(format('public.%I', item.table_name));
    IF table_oid IS NULL THEN
      CONTINUE;
    END IF;

    SELECT attnum INTO column_number
    FROM pg_catalog.pg_attribute
    WHERE attrelid = table_oid
      AND attname = item.column_name
      AND attnum > 0
      AND NOT attisdropped;

    IF column_number IS NULL THEN
      CONTINUE;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_index idx
      WHERE idx.indrelid = table_oid
        AND idx.indisvalid
        AND idx.indisready
        AND idx.indkey[0] = column_number
    ) INTO has_leading_index;

    IF NOT has_leading_index THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (%I)',
        item.index_name,
        item.table_name,
        item.column_name
      );
    END IF;
  END LOOP;
END
$migration$;
