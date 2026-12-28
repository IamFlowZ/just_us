/**
 * Migration 0007 against Postgres: the confirm-token check (its null case included) and the writer
 * group role's exact rights. Statements run as the role through SET LOCAL ROLE in a transaction that
 * is rolled back, so no login role is needed.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { quotePostgresIdentifier } from './database-admin.js';
import { magicLinkTokens, sends, subscribers } from './schema/subscribers.js';
import {
  SUBSCRIBER_WRITER_ROLE,
  SUBSCRIBER_WRITER_TABLES,
  TABLE_ACCESS,
} from './schema/table-access.js';
import {
  expectConstraintViolation,
  findPostgresError,
  POSTGRES_ERROR_CODES,
} from './testing/postgres-errors.js';
import { singleRow } from './testing/rows.js';
import { useTestDatabase } from './testing/use-test-database.js';

const CONFIRM_CHECK = 'magic_link_tokens_confirm_has_districts';
const FOUR_IDS = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const EXPIRES_AT = new Date('2026-12-29T00:00:00Z');

describe('migration 0007', () => {
  const testDatabase = useTestDatabase();

  async function insertSubscriber(): Promise<string> {
    const rows = await testDatabase.db
      .insert(subscribers)
      .values({ email: 'resident@example.invalid', unsubscribeToken: randomUUID() })
      .returning({ id: subscribers.id });
    return singleRow(rows, 'subscriber').id;
  }

  async function insertToken(
    values: Partial<typeof magicLinkTokens.$inferInsert>,
  ): Promise<unknown> {
    return testDatabase.db.insert(magicLinkTokens).values({
      subscriberId: await insertSubscriber(),
      tokenHash: randomUUID(),
      purpose: 'confirm',
      expiresAt: EXPIRES_AT,
      districtIds: FOUR_IDS,
      districtCycle: '2026',
      ...values,
    });
  }

  it('accepts a confirm token with four districts and a cycle, and a manage token without them', async () => {
    await expect(insertToken({})).resolves.toBeDefined();
    await testDatabase.db.delete(subscribers);
    await expect(
      insertToken({ purpose: 'manage', districtIds: null, districtCycle: null }),
    ).resolves.toBeDefined();
  });

  it.each([
    ['null districts', { districtIds: null }],
    ['no districts', { districtIds: [] }],
    ['three districts', { districtIds: FOUR_IDS.slice(1) }],
    ['no cycle', { districtCycle: null }],
  ])('refuses a confirm token with %s', async (_name, values) => {
    await expectConstraintViolation(insertToken(values), CONFIRM_CHECK);
  });

  it('stores the send status unknown', async () => {
    const enumValues = await testDatabase.pool.query<{ label: string }>(
      `select unnest(enum_range(null::send_status))::text as label`,
    );
    expect(enumValues.rows.map((row) => row.label)).toEqual(sends.status.enumValues);
  });

  it('grants the writer group exactly SELECT, INSERT and UPDATE on its three tables', async () => {
    const privileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'];
    const result = await testDatabase.pool.query<{ table_name: string; privilege: string }>(
      `select t.name as table_name, p.name as privilege
         from unnest($1::text[]) as t(name) cross join unnest($2::text[]) as p(name)
        where has_table_privilege($3, quote_ident(t.name), p.name)`,
      [Object.keys(TABLE_ACCESS), privileges, SUBSCRIBER_WRITER_ROLE],
    );
    const granted = result.rows.map((row) => `${row.table_name} ${row.privilege}`).sort();
    expect(granted).toEqual(
      SUBSCRIBER_WRITER_TABLES.flatMap((table) =>
        ['SELECT', 'INSERT', 'UPDATE'].map((privilege) => `${table} ${privilege}`),
      ).sort(),
    );
  });

  it.each([
    ['delete a subscriber', 'delete from subscribers'],
    ['truncate tokens', 'truncate magic_link_tokens'],
    ['read sends', 'select * from sends'],
    ['write sends', "update sends set status = 'sent'"],
    ['read page views', 'select * from page_views_daily'],
    ['read public tables', 'select * from bills'],
  ])('refuses the writer group to %s', async (_name, statement) => {
    const client = await testDatabase.pool.connect();
    try {
      await client.query('begin');
      await client.query(`set local role ${quotePostgresIdentifier(SUBSCRIBER_WRITER_ROLE)}`);
      const error = await client.query(statement).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(findPostgresError(error)?.code).toBe(POSTGRES_ERROR_CODES.insufficientPrivilege);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('cannot log in and is not a superuser', async () => {
    const result = await testDatabase.pool.query(
      'select rolcanlogin, rolsuper from pg_roles where rolname = $1',
      [SUBSCRIBER_WRITER_ROLE],
    );
    expect(result.rows).toEqual([{ rolcanlogin: false, rolsuper: false }]);
  });
});
