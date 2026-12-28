import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { describe, expect, it } from 'vitest';
import { applyMigrations, MIGRATIONS_FOLDER } from './migrations.js';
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
  'page_view_log_files',
  'page_views_daily',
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
  'term_date_source',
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
  'summaries_official_idx',
  'summaries_current_vote_idx',
  'summaries_review_queue_idx',
  'terms_current_idx',
  'vote_positions_legislator_idx',
  'votes_bill_idx',
  'votes_date_idx',
];

/** Every committed migration, in journal order, as drizzle's migrator reads them. */
const COMMITTED_MIGRATIONS = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });

/** The soft-delete migration (M1-10) and the seven tables it gives `removed_at`. */
const SOFT_DELETE_MIGRATION_FILE = '0001_soft_deletes.sql';
const SOFT_DELETE_TABLES = [
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'subscriber_districts',
  'terms',
  'vote_positions',
  'votes',
];
/** The only statement shape `0001_soft_deletes.sql` may contain: a nullable, default-free column. */
const ADD_REMOVED_AT_STATEMENT =
  /^ALTER TABLE "([a-z_]+)" ADD COLUMN "removed_at" timestamp with time zone;$/;
/** drizzle-kit's separator between statements in one migration file. */
const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

/**
 * The first entry of the committed journal, plus the journal itself, read without trusting its
 * shape (drizzle-kit writes `{ ..., entries: [{ idx, version, when, tag, breakpoints }] }`).
 */
async function readInitialJournalEntry(): Promise<{
  readonly journal: Readonly<Record<string, unknown>>;
  readonly initialEntry: { readonly tag: string };
}> {
  const parsed: unknown = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  );
  if (typeof parsed !== 'object' || parsed === null || !('entries' in parsed)) {
    throw new Error('meta/_journal.json has no entries');
  }
  const { entries } = parsed;
  const initialEntry: unknown = Array.isArray(entries) ? entries[0] : undefined;
  if (
    typeof initialEntry !== 'object' ||
    initialEntry === null ||
    !('tag' in initialEntry) ||
    typeof initialEntry.tag !== 'string'
  ) {
    throw new Error('meta/_journal.json has no initial entry with a tag');
  }
  return { journal: { ...parsed }, initialEntry: { ...initialEntry, tag: initialEntry.tag } };
}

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
      expect(indexDefinitions.get('summaries_official_idx')).toMatch(/^CREATE UNIQUE INDEX/);
      expect(indexDefinitions.get('summaries_official_idx')).toContain(
        'WHERE ((model IS NULL) AND (bill_version_id IS NOT NULL))',
      );
      expect(indexDefinitions.get('summaries_review_queue_idx')).toContain('pending_review');
      expect(indexDefinitions.get('terms_current_idx')).toContain('WHERE (end_on IS NULL)');
      expect(indexDefinitions.get('subscribers_email_idx')).toMatch(/^CREATE UNIQUE INDEX/);
      expect(indexDefinitions.get('subscribers_email_idx')).toContain('lower(email)');

      const constraints = await handle.pool.query<DefinitionRow>(
        `select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
         where conrelid in ('districts'::regclass, 'summaries'::regclass, 'sends'::regclass,
                           'terms'::regclass)`,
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
      expect(constraintDefinitions.get('terms_open_end_derived')).toBe(
        "CHECK (((end_on IS NOT NULL) OR (end_source = 'derived'::term_date_source)))",
      );

      // 0000_initial_schema, 0001_soft_deletes, 0002_ingest_runs_source_modified_at,
      // 0003_summary_generator_lsa, 0004_web_reader_role, 0005_term_date_sources, 0006_page_views
      // and 0007_subscriber_suppression.
      expect(COMMITTED_MIGRATIONS).toHaveLength(8);
      const appliedBefore = await handle.pool.query<{ count: number }>(
        'select count(*)::int as count from drizzle.__drizzle_migrations',
      );
      expect(appliedBefore.rows[0]?.count).toBe(COMMITTED_MIGRATIONS.length);

      await applyMigrations(handle);
      const appliedAfter = await handle.pool.query<{ count: number }>(
        'select count(*)::int as count from drizzle.__drizzle_migrations',
      );
      expect(appliedAfter.rows[0]?.count).toBe(COMMITTED_MIGRATIONS.length);
    });
  }, 60_000);

  describe('0001_soft_deletes (M1-10)', () => {
    it('only adds a nullable, default-free removed_at column, to exactly the seven removable tables', async () => {
      const text = await readFile(join(MIGRATIONS_FOLDER, SOFT_DELETE_MIGRATION_FILE), 'utf8');
      const statements = text
        .split(STATEMENT_BREAKPOINT)
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0);

      const tables = statements.map((statement) => {
        const match = ADD_REMOVED_AT_STATEMENT.exec(statement);
        expect(
          match,
          `statement is not an additive removed_at column: ${statement}`,
        ).not.toBeNull();
        return match?.[1];
      });
      expect(tables.toSorted()).toEqual(SOFT_DELETE_TABLES);
    });

    it('is stamped after every earlier migration, so databases already migrated still apply it', () => {
      // Drizzle's migrator applies a migration only when its journal `when` is later than the
      // newest one already applied; a clock-skewed stamp would be skipped silently.
      const stamps = COMMITTED_MIGRATIONS.map((migration) => migration.folderMillis);
      for (const [index, stamp] of stamps.entries()) {
        const previous = stamps[index - 1];
        if (previous !== undefined) {
          expect(
            stamp,
            `migration ${index} is stamped after migration ${index - 1}`,
          ).toBeGreaterThan(previous);
        }
      }
    });

    it('adds no index on removed_at (readers use the existing indexes)', async () => {
      await withFreshDatabase(async ({ handle }) => {
        await applyMigrations(handle);

        const indexes = await handle.pool.query<DefinitionRow>(
          `select indexname as name, indexdef as definition from pg_indexes
           where schemaname = 'public' and indexdef ilike '%removed_at%'`,
        );
        expect(indexes.rows).toEqual([]);
      });
    }, 30_000);

    it('upgrades a database already at 0000: existing rows read removed_at null, which means live', async () => {
      // A migrations folder holding only 0000, as every database created before M1-10 saw it.
      const initialOnlyFolder = await mkdtemp(join(tmpdir(), 'just-us-migrations-0000-'));
      try {
        const { journal, initialEntry } = await readInitialJournalEntry();
        await mkdir(join(initialOnlyFolder, 'meta'));
        await copyFile(
          join(MIGRATIONS_FOLDER, `${initialEntry.tag}.sql`),
          join(initialOnlyFolder, `${initialEntry.tag}.sql`),
        );
        await writeFile(
          join(initialOnlyFolder, 'meta', '_journal.json'),
          JSON.stringify({ ...journal, entries: [initialEntry] }),
        );

        await withFreshDatabase(async ({ handle }) => {
          await migrate(handle.db, { migrationsFolder: initialOnlyFolder });
          // Rows written before the upgrade, with raw SQL: the Drizzle schema already names
          // removed_at, which does not exist yet.
          await handle.pool.query(
            `with session as (
               insert into legislative_sessions (level, identifier, name)
               values ('federal', '119', '119th Congress') returning id
             ), bill as (
               insert into bills (level, source, source_id, session_id, chamber, bill_type, number,
                                  identifier, slug, title)
               select 'federal', 'congress_gov', '119-hr-1', id, 'house', 'hr', 1, 'H.R. 1',
                      'hr-1-119', 'Bill 1' from session returning id
             )
             insert into sponsorships (bill_id, sponsor_name, role, is_primary, source_key)
             select id, 'Sponsor', 'sponsor', true, 'S001' from bill`,
          );

          await applyMigrations(handle);

          const applied = await handle.pool.query<{ count: number }>(
            'select count(*)::int as count from drizzle.__drizzle_migrations',
          );
          expect(applied.rows[0]?.count).toBe(COMMITTED_MIGRATIONS.length);
          const stored = await handle.pool.query<{ removed_at: Date | null }>(
            'select removed_at from sponsorships',
          );
          expect(stored.rows).toEqual([{ removed_at: null }]);
        });
      } finally {
        await rm(initialOnlyFolder, { recursive: true, force: true });
      }
    }, 60_000);
  });

  describe('0003_summary_generator_lsa (M2-11)', () => {
    /** One bill version to hang summaries on, written with raw SQL. */
    const INSERT_VERSION = `with session as (
        insert into legislative_sessions (level, identifier, name)
        values ('state', '2026', '2026 Regular Session') returning id
      ), bill as (
        insert into bills (level, source, source_id, session_id, chamber, bill_type, number,
                           identifier, slug, title)
        select 'state', 'openstates', 'ocd-bill/test', id, 'house', 'hb', 1001, 'HB 1001',
               'hb-1001-2026', 'Housing matters.' from session returning id
      )
      insert into bill_versions (bill_id, sequence, source_key, name)
      select id, 1, 'HB1001.01.INTR', 'Introduced House Bill (H)' from bill returning id`;
    const INSERT_OFFICIAL_SUMMARY = `insert into summaries
        (bill_version_id, generator, headline, body_markdown, structured, input_sha256,
         review_status, is_current)
      values ($1, $2, 'Housing matters.', 'Digest text.', '{}', 'hash-1', 'auto_approved', $3)`;

    it('accepts lsa and rejects a second model-less row with the same (version, generator, hash)', async () => {
      await withFreshDatabase(async ({ handle }) => {
        await applyMigrations(handle);
        const version = await handle.pool.query<{ id: string }>(INSERT_VERSION);
        const versionId = version.rows[0]?.id;
        expect(versionId).toBeDefined();

        await handle.pool.query(INSERT_OFFICIAL_SUMMARY, [versionId, 'lsa', true]);
        await expect(
          handle.pool.query(INSERT_OFFICIAL_SUMMARY, [versionId, 'lsa', false]),
        ).rejects.toMatchObject({ code: '23505', constraint: 'summaries_official_idx' });
        // Another generator with the same text hash is a different official row.
        await handle.pool.query(INSERT_OFFICIAL_SUMMARY, [versionId, 'crs', false]);

        const stored = await handle.pool.query<{ generator: string }>(
          'select generator from summaries order by generator',
        );
        expect(stored.rows.map((row) => row.generator)).toEqual(['crs', 'lsa']);
      });
    }, 30_000);

    it('orders lsa between crs and human, the order TypeScript sees', async () => {
      await withFreshDatabase(async ({ handle }) => {
        await applyMigrations(handle);
        const labels = await handle.pool.query<{ label: string }>(
          `select enumlabel as label from pg_enum
           where enumtypid = 'summary_generator'::regtype order by enumsortorder`,
        );
        expect(labels.rows.map((row) => row.label)).toEqual(['llm', 'crs', 'lsa', 'human']);
      });
    }, 30_000);
  });
  describe('0005_term_date_sources (M2-17)', () => {
    /** The tag of the migration under test; every journal entry before it is "already applied". */
    const TERM_DATE_SOURCES_TAG = '0005_term_date_sources';

    it('upgrades a database at 0004: existing terms read derived/derived, and an open published end is refused', async () => {
      const beforeFolder = await mkdtemp(join(tmpdir(), 'just-us-migrations-0004-'));
      try {
        const journal: unknown = JSON.parse(
          await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
        );
        if (typeof journal !== 'object' || journal === null || !('entries' in journal)) {
          throw new Error('meta/_journal.json has no entries');
        }
        const entries: readonly unknown[] = Array.isArray(journal.entries) ? journal.entries : [];
        const tagOf = (entry: unknown): string =>
          typeof entry === 'object' &&
          entry !== null &&
          'tag' in entry &&
          typeof entry.tag === 'string'
            ? entry.tag
            : '';
        const cut = entries.findIndex((entry) => tagOf(entry) === TERM_DATE_SOURCES_TAG);
        expect(cut).toBeGreaterThan(0);
        const earlierEntries = entries.slice(0, cut);
        await mkdir(join(beforeFolder, 'meta'));
        for (const entry of earlierEntries) {
          await copyFile(
            join(MIGRATIONS_FOLDER, `${tagOf(entry)}.sql`),
            join(beforeFolder, `${tagOf(entry)}.sql`),
          );
        }
        await writeFile(
          join(beforeFolder, 'meta', '_journal.json'),
          JSON.stringify({ ...journal, entries: earlierEntries }),
        );

        await withFreshDatabase(async ({ handle }) => {
          await migrate(handle.db, { migrationsFolder: beforeFolder });
          // Raw SQL: the Drizzle schema already names the new columns.
          await handle.pool.query(
            `with legislator as (
               insert into legislators (level, source, source_id, slug, display_name)
               values ('state', 'openstates', 'ocd-person/test', 'test-person', 'Test Person')
               returning id
             ), district as (
               insert into districts (level, chamber, state, number, code, name)
               values ('state', 'house', 'IN', 41, 'IN-HD-41', 'House District 41') returning id
             )
             insert into terms (legislator_id, district_id, chamber, start_on, end_on, source_ref)
             select legislator.id, district.id, 'house', d.start_on::date, d.end_on::date,
                    'openstates:current_role'
               from legislator, district,
                    (values ('2025-11-18', '2026-11-03'), ('2026-11-04', null)) as d(start_on, end_on)`,
          );

          await applyMigrations(handle);

          const stored = await handle.pool.query<{
            start_on: string;
            start_source: string;
            end_source: string;
          }>(
            `select start_on::text, start_source::text, end_source::text from terms order by start_on`,
          );
          expect(stored.rows).toEqual([
            { start_on: '2025-11-18', start_source: 'derived', end_source: 'derived' },
            { start_on: '2026-11-04', start_source: 'derived', end_source: 'derived' },
          ]);
          // A closed term may carry a published end; an open one may not.
          await handle.pool.query(
            `update terms set end_source = 'published', start_source = 'published'
              where end_on is not null`,
          );
          await expect(
            handle.pool.query(`update terms set end_source = 'published' where end_on is null`),
          ).rejects.toMatchObject({ code: '23514', constraint: 'terms_open_end_derived' });
        });
      } finally {
        await rm(beforeFolder, { recursive: true, force: true });
      }
    }, 60_000);
  });
});
