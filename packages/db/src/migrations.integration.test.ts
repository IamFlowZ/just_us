import { describe, expect, it } from 'vitest';
import { applyMigrations } from './migrations.js';
import { withFreshDatabase } from './testing/fresh-database.js';

const EXPECTED_TABLES = [
  'bill_actions',
  'bill_versions',
  'bills',
  'digest_issues',
  'districts',
  'ingest_runs',
  'legislative_sessions',
  'legislator_identifiers',
  'legislators',
  'magic_link_tokens',
  'sends',
  'sponsorships',
  'subscriber_districts',
  'subscribers',
  'summaries',
  'terms',
  'vote_positions',
  'votes',
];

const EXPECTED_ENUMS = [
  'chamber',
  'digest_cadence',
  'government_level',
  'issue_status',
  'review_status',
  'run_status',
  'send_status',
  'source_system',
  'subscriber_status',
  'summary_generator',
  'token_purpose',
  'vote_option',
];

const EXPECTED_NAMED_INDEXES = [
  'bill_actions_date_idx',
  'bills_session_idx',
  'bills_source_updated_idx',
  'ingest_runs_scope_idx',
  'sponsorships_legislator_idx',
  'subscribers_email_idx',
  'summaries_cache_idx',
  'summaries_current_bv_idx',
  'summaries_current_vote_idx',
  'summaries_review_queue_idx',
  'terms_current_idx',
  'vote_positions_legislator_idx',
  'votes_bill_idx',
  'votes_date_idx',
];

interface NameRow {
  readonly name: string;
}

interface DefinitionRow {
  readonly name: string;
  readonly definition: string;
}

/**
 * The descending indexes, exactly as Postgres reports them. Plain `DESC` means NULLS FIRST, the
 * order `order by x desc` asks for; `DESC NULLS LAST` here would stop those sorts using the index.
 */
const DESCENDING_INDEX_DEFINITIONS = {
  bills_session_idx:
    'CREATE INDEX bills_session_idx ON public.bills USING btree (session_id, latest_action_on DESC)',
  ingest_runs_scope_idx:
    'CREATE INDEX ingest_runs_scope_idx ON public.ingest_runs USING btree (scope, started_at DESC)',
  sponsorships_legislator_idx:
    'CREATE INDEX sponsorships_legislator_idx ON public.sponsorships USING btree (legislator_id, sponsored_on DESC)',
  votes_date_idx: 'CREATE INDEX votes_date_idx ON public.votes USING btree (voted_on DESC)',
} as const;

interface ExplainRow {
  readonly 'QUERY PLAN': string;
}

describe('migrations', () => {
  it('create descending indexes that plain `order by ... desc` sorts can use', async () => {
    await withFreshDatabase(async ({ handle }) => {
      await applyMigrations(handle);

      const indexes = await handle.pool.query<DefinitionRow>(
        `select indexname as name, indexdef as definition from pg_indexes
         where schemaname = 'public' and indexname = any($1)`,
        [Object.keys(DESCENDING_INDEX_DEFINITIONS)],
      );
      expect(Object.fromEntries(indexes.rows.map((row) => [row.name, row.definition]))).toEqual(
        DESCENDING_INDEX_DEFINITIONS,
      );

      const client = await handle.pool.connect();
      try {
        // Make the alternatives prohibitively expensive so the plan shows whether the index fits.
        await client.query('set enable_seqscan = off');
        await client.query('set enable_sort = off');
        const plan = await client.query<ExplainRow>(
          'explain select id from votes order by voted_on desc limit 10',
        );
        const planText = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
        expect(planText).toContain('Index Scan using votes_date_idx on votes');
        expect(planText).not.toContain('Sort');
      } finally {
        await client.query('reset all');
        client.release();
      }
    });
  }, 30_000);

  it('apply to a fresh database and are idempotent', async () => {
    await withFreshDatabase(async ({ handle }) => {
      await applyMigrations(handle);

      const tables = await handle.pool.query<NameRow>(
        `select table_name as name from information_schema.tables
         where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
      );
      expect(tables.rows.map((row) => row.name)).toEqual(EXPECTED_TABLES);

      const enums = await handle.pool.query<NameRow>(
        `select typname as name from pg_type
         where typtype = 'e' and typnamespace = 'public'::regnamespace order by 1`,
      );
      expect(enums.rows.map((row) => row.name)).toEqual(EXPECTED_ENUMS);

      const indexes = await handle.pool.query<DefinitionRow>(
        `select indexname as name, indexdef as definition from pg_indexes where schemaname = 'public'`,
      );
      const indexDefinitions = new Map(indexes.rows.map((row) => [row.name, row.definition]));
      for (const indexName of EXPECTED_NAMED_INDEXES) {
        expect(indexDefinitions.has(indexName), `index ${indexName} exists`).toBe(true);
      }
      expect(indexDefinitions.get('summaries_cache_idx')).toMatch(/^CREATE UNIQUE INDEX/);
      expect(indexDefinitions.get('summaries_cache_idx')).toContain(
        'WHERE (bill_version_id IS NOT NULL)',
      );
      expect(indexDefinitions.get('summaries_current_bv_idx')).toContain(
        'WHERE (is_current AND (bill_version_id IS NOT NULL))',
      );
      expect(indexDefinitions.get('summaries_current_vote_idx')).toContain(
        'WHERE (is_current AND (vote_id IS NOT NULL))',
      );
      expect(indexDefinitions.get('summaries_review_queue_idx')).toContain('pending_review');
      expect(indexDefinitions.get('terms_current_idx')).toContain('WHERE (end_on IS NULL)');
      expect(indexDefinitions.get('subscribers_email_idx')).toMatch(/^CREATE UNIQUE INDEX/);
      expect(indexDefinitions.get('subscribers_email_idx')).toContain('lower(email)');

      const constraints = await handle.pool.query<DefinitionRow>(
        `select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
         where conrelid in ('districts'::regclass, 'summaries'::regclass, 'sends'::regclass)`,
      );
      const constraintDefinitions = new Map(
        constraints.rows.map((row) => [row.name, row.definition]),
      );
      expect(constraintDefinitions.get('districts_seat_unique')).toBe(
        'UNIQUE NULLS NOT DISTINCT (level, chamber, state, number, cycle)',
      );
      expect(constraintDefinitions.get('districts_code_cycle_unique')).toBe('UNIQUE (code, cycle)');
      expect(constraintDefinitions.get('summaries_exactly_one_target_check')).toBe(
        'CHECK ((num_nonnulls(bill_version_id, vote_id) = 1))',
      );
      expect(constraintDefinitions.get('sends_issue_id_subscriber_id_unique')).toBe(
        'UNIQUE (issue_id, subscriber_id)',
      );

      const appliedBefore = await handle.pool.query<{ count: number }>(
        'select count(*)::int as count from drizzle.__drizzle_migrations',
      );
      expect(appliedBefore.rows[0]?.count).toBe(1);

      await applyMigrations(handle);
      const appliedAfter = await handle.pool.query<{ count: number }>(
        'select count(*)::int as count from drizzle.__drizzle_migrations',
      );
      expect(appliedAfter.rows[0]?.count).toBe(1);
    });
  }, 60_000);
});
