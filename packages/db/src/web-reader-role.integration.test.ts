/**
 * M2-04: the web site's read-only group role (migration 0003) against Postgres. Every statement
 * runs as `justus_web_reader` through `SET LOCAL ROLE` inside a transaction that is rolled back, so
 * the owner connection of the test database impersonates the reader without a login role.
 */
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { quotePostgresIdentifier } from './database-admin.js';
import {
  type ClassifiedTableName,
  listTablesWithAccess,
  TABLE_ACCESS_LEVEL,
  WEB_READER_ROLE,
} from './schema/table-access.js';
import { findPostgresError, POSTGRES_ERROR_CODES } from './testing/postgres-errors.js';
import { useTestDatabase } from './testing/use-test-database.js';

const PUBLIC_TABLES = listTablesWithAccess(TABLE_ACCESS_LEVEL.public);
const PRIVATE_TABLES = listTablesWithAccess(TABLE_ACCESS_LEVEL.private);

/** Statement builders for every write a reader must be refused, given a quoted table name. */
const WRITE_STATEMENTS = {
  insert: (table: string) => `insert into ${table} default values`,
  update: (table: string, column: string) =>
    `update ${table} set ${column} = ${column} where false`,
  delete: (table: string) => `delete from ${table} where false`,
  truncate: (table: string) => `truncate table ${table}`,
} as const;

type WriteKind = keyof typeof WRITE_STATEMENTS;
const WRITE_KINDS = Object.keys(WRITE_STATEMENTS) as WriteKind[];

describe('justus_web_reader (migration 0003)', () => {
  const testDatabase = useTestDatabase();

  /**
   * Runs `statement` as the reader in a rolled-back transaction. `prepare` runs first, as the owner
   * (for example to create a table). Resolves with the error, or undefined when it succeeded.
   */
  async function runAsReader(
    statement: string,
    prepare?: (client: pg.PoolClient) => Promise<void>,
  ): Promise<unknown> {
    const client = await testDatabase.pool.connect();
    try {
      await client.query('begin');
      await prepare?.(client);
      await client.query(`set local role ${quotePostgresIdentifier(WEB_READER_ROLE)}`);
      await client.query(statement);
      return undefined;
    } catch (error) {
      return error;
    } finally {
      await client.query('rollback');
      client.release();
    }
  }

  async function firstColumnOf(table: ClassifiedTableName): Promise<string> {
    const result = await testDatabase.pool.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = $1 order by ordinal_position limit 1`,
      [table],
    );
    const column = result.rows[0]?.column_name;
    if (column === undefined) {
      throw new Error(`table ${table} has no columns`);
    }
    return column;
  }

  it('exists as a role that cannot log in', async () => {
    const result = await testDatabase.pool.query<{ rolcanlogin: boolean; rolsuper: boolean }>(
      'select rolcanlogin, rolsuper from pg_roles where rolname = $1',
      [WEB_READER_ROLE],
    );
    expect(result.rows).toEqual([{ rolcanlogin: false, rolsuper: false }]);
  });

  it.each(PUBLIC_TABLES)('may SELECT the public table %s', async (table) => {
    const error = await runAsReader(`select * from ${quotePostgresIdentifier(table)} limit 1`);
    expect(error).toBeUndefined();
  });

  it.each(PRIVATE_TABLES)('is refused SELECT on the private table %s', async (table) => {
    const error = await runAsReader(`select * from ${quotePostgresIdentifier(table)} limit 1`);
    expect(findPostgresError(error)?.code).toBe(POSTGRES_ERROR_CODES.insufficientPrivilege);
  });

  const writeCases = [...PUBLIC_TABLES, ...PRIVATE_TABLES].flatMap((table) =>
    WRITE_KINDS.map((kind) => [kind, table] as const),
  );

  it.each(writeCases)('is refused %s on %s', async (kind, table) => {
    const quotedTable = quotePostgresIdentifier(table);
    const column = quotePostgresIdentifier(await firstColumnOf(table));
    const error = await runAsReader(WRITE_STATEMENTS[kind](quotedTable, column));
    expect(findPostgresError(error)?.code).toBe(POSTGRES_ERROR_CODES.insufficientPrivilege);
  });

  it('may SELECT a table the migrating role creates later (default privileges)', async () => {
    const probeTable = quotePostgresIdentifier('web_reader_default_privilege_probe');
    const error = await runAsReader(`select * from ${probeTable}`, async (client) => {
      await client.query(`create table ${probeTable} (id integer primary key)`);
    });
    expect(error).toBeUndefined();
  });

  it('has no access to the drizzle migration journal', async () => {
    const error = await runAsReader('select * from drizzle.__drizzle_migrations limit 1');
    expect(findPostgresError(error)?.code).toBe(POSTGRES_ERROR_CODES.insufficientPrivilege);
  });
});
