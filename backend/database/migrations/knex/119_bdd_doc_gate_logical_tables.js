const DYNAMIC_VIEW_SQL = `
CREATE OR REPLACE VIEW bdd_doc_gate AS
WITH logical_tables AS (
  SELECT id, name
  FROM universal_tables
  WHERE name IN ('bdd_specs', 'bdd_criteria', 'bdd_tests', 'bdd_test_runs')
),
specs AS (
  SELECT
    tr.id AS spec_id,
    (tr.data->>'source_doc_id')::int AS source_doc_id,
    tr.updated_at AS spec_updated_at
  FROM table_rows tr
  JOIN logical_tables lt ON lt.id = tr.table_id AND lt.name = 'bdd_specs'
  WHERE tr.data \\? 'source_doc_id'
    AND (tr.data->>'source_doc_id') ~ '^-\\?\\d+$'
),
criteria AS (
  SELECT
    tr.id AS criterion_id,
    (tr.data->>'spec_id')::int AS spec_id,
    tr.data->>'priority' AS priority,
    tr.data->>'status' AS status,
    tr.updated_at AS criterion_updated_at
  FROM table_rows tr
  JOIN logical_tables lt ON lt.id = tr.table_id AND lt.name = 'bdd_criteria'
  WHERE tr.data \\? 'spec_id'
    AND (tr.data->>'spec_id') ~ '^-\\?\\d+$'
),
tests AS (
  SELECT
    tr.id AS test_id,
    (tr.data->>'criterion_id')::int AS criterion_id
  FROM table_rows tr
  JOIN logical_tables lt ON lt.id = tr.table_id AND lt.name = 'bdd_tests'
  WHERE tr.data \\? 'criterion_id'
    AND (tr.data->>'criterion_id') ~ '^-\\?\\d+$'
),
latest_runs AS (
  SELECT DISTINCT ON (t.criterion_id)
    t.criterion_id,
    r.id AS run_id,
    r.data->>'status' AS run_status,
    COALESCE(NULLIF(r.data->>'finished_at', '')::timestamptz, r.updated_at) AS run_ts
  FROM tests t
  JOIN logical_tables lt ON lt.name = 'bdd_test_runs'
  JOIN table_rows r
    ON r.table_id = lt.id
   AND (r.data->>'test_id') ~ '^-\\?\\d+$'
   AND (r.data->>'test_id')::int = t.test_id
  ORDER BY t.criterion_id,
    COALESCE(NULLIF(r.data->>'finished_at', '')::timestamptz, r.updated_at) DESC
)
SELECT
  s.source_doc_id,
  s.spec_id,
  COUNT(*) FILTER (WHERE c.priority = 'must')::int AS must_total,
  COUNT(*) FILTER (WHERE c.priority = 'must' AND c.status = 'verified')::int AS must_verified,
  COUNT(*) FILTER (WHERE c.priority = 'must' AND c.status = 'failed')::int AS must_failed,
  (COUNT(*) FILTER (WHERE c.priority = 'must') > 0
    AND COUNT(*) FILTER (WHERE c.priority = 'must')
      = COUNT(*) FILTER (WHERE c.priority = 'must' AND c.status = 'verified')) AS ready,
  GREATEST(MAX(s.spec_updated_at), MAX(c.criterion_updated_at), MAX(lr.run_ts)) AS updated_at
FROM specs s
LEFT JOIN criteria c ON c.spec_id = s.spec_id
LEFT JOIN latest_runs lr ON lr.criterion_id = c.criterion_id
GROUP BY s.source_doc_id, s.spec_id
`;

const LEGACY_VIEW_SQL = `
CREATE OR REPLACE VIEW bdd_doc_gate AS
WITH specs AS (
  SELECT id AS spec_id, (data->>'source_doc_id')::int AS source_doc_id, updated_at AS spec_updated_at
  FROM table_rows
  WHERE table_id = 7255 AND data \\? 'source_doc_id' AND (data->>'source_doc_id') ~ '^-\\?\\d+$'
),
criteria AS (
  SELECT id AS criterion_id, (data->>'spec_id')::int AS spec_id,
    data->>'priority' AS priority, data->>'status' AS status, updated_at AS criterion_updated_at
  FROM table_rows
  WHERE table_id = 7256 AND data \\? 'spec_id' AND (data->>'spec_id') ~ '^-\\?\\d+$'
),
tests AS (
  SELECT id AS test_id, (data->>'criterion_id')::int AS criterion_id
  FROM table_rows
  WHERE table_id = 7258 AND data \\? 'criterion_id' AND (data->>'criterion_id') ~ '^-\\?\\d+$'
),
latest_runs AS (
  SELECT DISTINCT ON (t.criterion_id) t.criterion_id, r.id AS run_id,
    r.data->>'status' AS run_status,
    COALESCE(NULLIF(r.data->>'finished_at', '')::timestamptz, r.updated_at) AS run_ts
  FROM tests t
  JOIN table_rows r ON r.table_id = 7259
    AND (r.data->>'test_id') ~ '^-\\?\\d+$'
    AND (r.data->>'test_id')::int = t.test_id
  ORDER BY t.criterion_id,
    COALESCE(NULLIF(r.data->>'finished_at', '')::timestamptz, r.updated_at) DESC
)
SELECT
  s.source_doc_id, s.spec_id,
  COUNT(*) FILTER (WHERE c.priority = 'must')::int AS must_total,
  COUNT(*) FILTER (WHERE c.priority = 'must' AND c.status = 'verified')::int AS must_verified,
  COUNT(*) FILTER (WHERE c.priority = 'must' AND c.status = 'failed')::int AS must_failed,
  (COUNT(*) FILTER (WHERE c.priority = 'must') > 0
    AND COUNT(*) FILTER (WHERE c.priority = 'must')
      = COUNT(*) FILTER (WHERE c.priority = 'must' AND c.status = 'verified')) AS ready,
  GREATEST(MAX(s.spec_updated_at), MAX(c.criterion_updated_at), MAX(lr.run_ts)) AS updated_at
FROM specs s
LEFT JOIN criteria c ON c.spec_id = s.spec_id
LEFT JOIN latest_runs lr ON lr.criterion_id = c.criterion_id
GROUP BY s.source_doc_id, s.spec_id
`;

function isPostgres(knex) {
  return ['pg', 'postgresql'].includes(knex.client.config.client);
}

export async function up(knex) {
  if (!isPostgres(knex)) return;
  await knex.raw(DYNAMIC_VIEW_SQL);
}

export async function down(knex) {
  if (!isPostgres(knex)) return;
  await knex.raw(LEGACY_VIEW_SQL);
}
