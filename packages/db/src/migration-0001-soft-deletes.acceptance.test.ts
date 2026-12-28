/**
 * M1-10 acceptance (independent of the implementer's tests): the migration itself, read straight
 * off disk. Derived from the acceptance criterion "Migration `0001` adds `removed_at timestamptz`
 * (nullable) to every set-replaced or vanish-prone table" and the design's own description of the
 * migration (docs/design/M1-10-soft-deletes.md §1.2): seven additive `ADD COLUMN` statements, no
 * index, no default, and a journal `when` that strictly increases so clock skew on the generating
 * machine can never make `0001` apply before `0000` (§1.2, "Journal order matters").
 *
 * No database is needed: this reads the committed SQL and journal files directly, so it also proves
 * those files are the ones actually committed (as opposed to, say, a snapshot that only exists on
 * the implementer's machine).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './migrations.js';

/** The amended acceptance criterion 1's seven tables (terms in, legislator_identifiers out). */
const EXPECTED_TABLES_WITH_REMOVED_AT: ReadonlySet<string> = new Set([
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'vote_positions',
  'votes',
  'terms',
  'subscriber_districts',
]);

/** One `ALTER TABLE "<table>" ADD COLUMN "removed_at" timestamp with time zone` statement. */
const ADD_REMOVED_AT_STATEMENT_PATTERN =
  /^ALTER TABLE "([a-z_]+)" ADD COLUMN "removed_at" timestamp with time zone;?$/;

function readMigrationFile(fileName: string): string {
  return readFileSync(`${MIGRATIONS_FOLDER}/${fileName}`, 'utf8');
}

/** Drizzle-kit joins statements with this marker; splitting on it recovers the individual statements. */
function splitStatements(sql: string): ReadonlyArray<string> {
  return sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

describe('migration 0001_soft_deletes.sql is additive-only (AC 1; design §1.2)', () => {
  const statements = splitStatements(readMigrationFile('0001_soft_deletes.sql'));

  it('has exactly one statement per expected table: no more, no fewer', () => {
    expect(statements).toHaveLength(EXPECTED_TABLES_WITH_REMOVED_AT.size);
  });

  it.each(statements.map((statement) => [statement] as const))(
    'statement matches ALTER TABLE ... ADD COLUMN "removed_at" exactly: %s',
    (statement) => {
      expect(statement).toMatch(ADD_REMOVED_AT_STATEMENT_PATTERN);
    },
  );

  it('touches exactly the seven tables the amended acceptance criterion names', () => {
    const tables = statements.map((statement) => {
      const match = ADD_REMOVED_AT_STATEMENT_PATTERN.exec(statement);
      if (match?.[1] === undefined) {
        throw new Error(`Statement does not match the expected shape: ${statement}`);
      }
      return match[1];
    });
    expect(new Set(tables)).toEqual(EXPECTED_TABLES_WITH_REMOVED_AT);
    expect(tables).toHaveLength(new Set(tables).size); // no table is touched twice
  });

  it('contains no DROP, CREATE INDEX, or CONSTRAINT: additive only, per the card and design §1.1 ("no new indexes")', () => {
    const wholeFile = readMigrationFile('0001_soft_deletes.sql').toUpperCase();
    expect(wholeFile).not.toContain('DROP ');
    expect(wholeFile).not.toContain('CREATE INDEX');
    expect(wholeFile).not.toContain('CREATE UNIQUE INDEX');
    expect(wholeFile).not.toContain('CONSTRAINT');
    expect(wholeFile).not.toContain('DEFAULT');
    expect(wholeFile).not.toContain('NOT NULL');
  });
});

describe('migration 0000_initial_schema.sql is unchanged by this card', () => {
  it('mentions no "removed_at" column: the column arrives only in 0001, never retrofitted into 0000', () => {
    const initialSchema = readMigrationFile('0000_initial_schema.sql');
    expect(initialSchema).not.toContain('removed_at');
  });
});

describe('the journal orders 0001 strictly after 0000 (design §1.2: "Journal order matters")', () => {
  interface JournalEntry {
    readonly idx: number;
    readonly tag: string;
    readonly when: number;
  }
  interface Journal {
    readonly entries: ReadonlyArray<JournalEntry>;
  }

  const journal: Journal = JSON.parse(
    readFileSync(`${MIGRATIONS_FOLDER}/meta/_journal.json`, 'utf8'),
  ) as Journal;

  it('lists the initial schema, then the soft-delete migration, then the later ones (M1-08)', () => {
    expect(journal.entries.map((entry) => entry.tag)).toEqual([
      '0000_initial_schema',
      '0001_soft_deletes',
      '0002_ingest_runs_source_modified_at',
      '0003_summary_generator_lsa',
      '0004_web_reader_role',
      '0005_term_date_sources',
      '0006_page_views',
      '0007_subscriber_suppression',
    ]);
  });

  it('assigns strictly increasing idx and strictly increasing "when" timestamps', () => {
    const sorted = [...journal.entries].sort((left, right) => left.idx - right.idx);
    for (let position = 1; position < sorted.length; position += 1) {
      const previous = sorted[position - 1];
      const current = sorted[position];
      if (previous === undefined || current === undefined) {
        throw new Error('journal entries array had a hole');
      }
      expect(current.idx).toBeGreaterThan(previous.idx);
      expect(current.when).toBeGreaterThan(previous.when);
    }
  });
});
