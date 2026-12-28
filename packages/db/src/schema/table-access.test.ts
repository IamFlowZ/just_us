import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from '../migrations.js';
import { listSchemaTableNames } from '../testing/test-database.js';
import {
  listTablesWithAccess,
  SUBSCRIBER_WRITER_ROLE,
  SUBSCRIBER_WRITER_TABLES,
  TABLE_ACCESS,
  TABLE_ACCESS_LEVEL,
  WEB_READER_ROLE,
} from './table-access.js';

/** `REVOKE ALL ON a, b, c FROM justus_web_reader;` in any committed migration. */
const REVOKE_FROM_READER = new RegExp(
  `REVOKE\\s+ALL\\s+ON\\s+([a-z_,\\s]+?)\\s+FROM\\s+${WEB_READER_ROLE}\\s*;`,
  'gi',
);

async function readMigrationSql(): Promise<string> {
  const files = (await readdir(MIGRATIONS_FOLDER)).filter((name) => name.endsWith('.sql')).sort();
  const contents = await Promise.all(
    files.map((name) => readFile(join(MIGRATIONS_FOLDER, name), 'utf8')),
  );
  return contents.join('\n');
}

function revokedTableNames(migrationSql: string): readonly string[] {
  return [...migrationSql.matchAll(REVOKE_FROM_READER)].flatMap((match) =>
    (match[1] ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name.length > 0),
  );
}

const sorted = (names: readonly string[]): readonly string[] => [...names].sort();

describe('TABLE_ACCESS classifies every table (M2-04)', () => {
  it('has exactly the schema’s tables, so a new table cannot merge unclassified', () => {
    expect(sorted(Object.keys(TABLE_ACCESS))).toEqual(sorted(listSchemaTableNames()));
  });

  it('keeps subscriber data and page-view statistics private and ingest output public', () => {
    expect(sorted(listTablesWithAccess(TABLE_ACCESS_LEVEL.private))).toEqual([
      'digest_issues',
      'magic_link_tokens',
      'page_view_log_files',
      'page_views_daily',
      'sends',
      'subscriber_districts',
      'subscribers',
    ]);
    expect(listTablesWithAccess(TABLE_ACCESS_LEVEL.public)).toContain('ingest_runs');
  });

  it('matches the migrations: every private table, and only those, is revoked from the reader', async () => {
    const revoked = revokedTableNames(await readMigrationSql());
    expect(sorted(revoked)).toEqual(sorted(listTablesWithAccess(TABLE_ACCESS_LEVEL.private)));
  });

  it('grants the reader default SELECT on future tables in a migration', async () => {
    expect(await readMigrationSql()).toMatch(
      new RegExp(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${WEB_READER_ROLE}`,
      ),
    );
  });
});

/** Every `GRANT <privileges> ON <tables> TO justus_subscriber_writer;` in the migrations. */
const GRANT_TO_WRITER = new RegExp(
  `GRANT\\s+([A-Z,\\s]+?)\\s+ON\\s+(?!SCHEMA)([a-z_,\\s]+?)\\s+TO\\s+${SUBSCRIBER_WRITER_ROLE}\\s*;`,
  'g',
);

const splitList = (list: string | undefined): readonly string[] =>
  (list ?? '').split(',').map((entry) => entry.trim());

describe('the subscriber writer role (M4-02)', () => {
  it('is granted SELECT, INSERT and UPDATE on SUBSCRIBER_WRITER_TABLES and nothing else', async () => {
    const grants = [...(await readMigrationSql()).matchAll(GRANT_TO_WRITER)];
    expect(grants).toHaveLength(1);
    expect(splitList(grants[0]?.[1])).toEqual(['SELECT', 'INSERT', 'UPDATE']);
    expect(sorted(splitList(grants[0]?.[2]))).toEqual(sorted(SUBSCRIBER_WRITER_TABLES));
  });

  it('writes only private tables, so justus_web still sees none of them', () => {
    expect(listTablesWithAccess(TABLE_ACCESS_LEVEL.private)).toEqual(
      expect.arrayContaining([...SUBSCRIBER_WRITER_TABLES]),
    );
  });
});
