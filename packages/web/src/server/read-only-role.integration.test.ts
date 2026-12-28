/**
 * assertReadOnlyRole against Postgres: it passes as justus_web_reader (impersonated with SET LOCAL
 * ROLE inside a rolled-back transaction) and throws as the owner the test database connects as.
 */
import { WEB_READER_ROLE, withTransaction } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { hasErrorCode } from '@just-us/shared';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES, WebDatabaseRoleNotReadOnlyError } from './errors.js';
import {
  assertReadOnlyRole,
  findReadOnlyViolations,
  type RolePrivilegeReport,
  readRolePrivilegeReport,
} from './read-only-role.js';

/** Rolls the transaction back after `use`, whatever it returns. */
class RollbackSignal extends Error {}

describe('assertReadOnlyRole', () => {
  const testDatabase = useTestDatabase();

  /**
   * Runs `grants` as the owner, then reads the report as the reader, in one rolled-back
   * transaction: the planted grants never outlive the test.
   */
  async function reportAsReader(grants: readonly string[] = []): Promise<RolePrivilegeReport> {
    let report: RolePrivilegeReport | undefined;
    await withTransaction(testDatabase.db, async (transaction) => {
      for (const statement of grants) {
        await transaction.execute(sql.raw(statement));
      }
      await transaction.execute(sql.raw(`set local role ${WEB_READER_ROLE}`));
      report = await readRolePrivilegeReport(transaction);
      throw new RollbackSignal();
    }).catch((error: unknown) => {
      if (!(error instanceof RollbackSignal)) {
        throw error;
      }
    });
    if (report === undefined) {
      throw new Error('the reader transaction produced no report');
    }
    return report;
  }

  it('passes as justus_web_reader and reports nothing writable or private', async () => {
    const report = await reportAsReader();
    expect(report).toEqual({
      roleName: WEB_READER_ROLE,
      isSuperuser: false,
      writableTables: [],
      writableSequences: [],
      readablePrivateTables: [],
      deletableTables: [],
      ownsObjects: false,
    });
    expect(findReadOnlyViolations(report)).toEqual([]);
  });

  it('sees a column-level SELECT grant on a private table', async () => {
    const report = await reportAsReader([
      `grant select (email) on subscribers to ${WEB_READER_ROLE}`,
    ]);
    expect(report.readablePrivateTables).toEqual(['subscribers']);
  });

  it('sees a column-level UPDATE or INSERT grant on a public table', async () => {
    const report = await reportAsReader([
      `grant update (title) on bills to ${WEB_READER_ROLE}`,
      `grant insert (scope) on ingest_runs to ${WEB_READER_ROLE}`,
    ]);
    expect(report.writableTables).toEqual(['bills', 'ingest_runs']);
  });

  it('sees USAGE or UPDATE on a sequence as writable', async () => {
    const report = await reportAsReader([
      'create sequence web_reader_probe_usage_seq',
      'create sequence web_reader_probe_update_seq',
      'create sequence web_reader_probe_select_seq',
      `grant usage on sequence web_reader_probe_usage_seq to ${WEB_READER_ROLE}`,
      `grant update on sequence web_reader_probe_update_seq to ${WEB_READER_ROLE}`,
      `grant select on sequence web_reader_probe_select_seq to ${WEB_READER_ROLE}`,
    ]);
    expect(report.writableSequences).toEqual([
      'web_reader_probe_update_seq',
      'web_reader_probe_usage_seq',
    ]);
  });

  it('scans schemas other than public, naming them', async () => {
    const report = await reportAsReader([
      'create schema web_reader_probe',
      'create table web_reader_probe.notes (id integer)',
      'create sequence web_reader_probe.counter',
      `grant usage on schema web_reader_probe to ${WEB_READER_ROLE}`,
      `grant insert on web_reader_probe.notes to ${WEB_READER_ROLE}`,
      `grant usage on sequence web_reader_probe.counter to ${WEB_READER_ROLE}`,
    ]);
    expect(report.writableTables).toEqual(['web_reader_probe.notes']);
    expect(report.writableSequences).toEqual(['web_reader_probe.counter']);
  });

  it('throws WEB_DATABASE_ROLE_NOT_READ_ONLY as the owner, naming the role and the tables', async () => {
    const error = await assertReadOnlyRole(testDatabase.db).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WebDatabaseRoleNotReadOnlyError);
    expect(hasErrorCode(error, WEB_ERROR_CODES.WEB_DATABASE_ROLE_NOT_READ_ONLY)).toBe(true);
    if (!(error instanceof WebDatabaseRoleNotReadOnlyError)) {
      return;
    }
    expect(error.violations).toContain('can write bills');
    expect(error.violations).toContain('can read the private table subscribers');
    expect(error.message).not.toMatch(/postgres(ql)?:\/\//);
  });
});
