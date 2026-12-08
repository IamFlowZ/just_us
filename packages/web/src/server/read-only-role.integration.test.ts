/**
 * assertReadOnlyRole against Postgres: it passes as justus_web_reader (impersonated with SET LOCAL
 * ROLE inside a rolled-back transaction) and throws as the owner the test database connects as.
 */
import { WEB_READER_ROLE } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { hasErrorCode } from '@just-us/shared';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES, WebDatabaseRoleNotReadOnlyError } from './errors.js';
import { assertReadOnlyRole, type RolePrivilegeReport } from './read-only-role.js';

/** Rolls the transaction back after `use`, whatever it returns. */
class RollbackSignal extends Error {}

describe('assertReadOnlyRole', () => {
  const testDatabase = useTestDatabase();

  async function asReader(): Promise<RolePrivilegeReport> {
    let report: RolePrivilegeReport | undefined;
    await testDatabase.db
      .transaction(async (transaction) => {
        await transaction.execute(sql.raw(`set local role ${WEB_READER_ROLE}`));
        report = await assertReadOnlyRole(transaction);
        throw new RollbackSignal();
      })
      .catch((error: unknown) => {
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
    expect(await asReader()).toEqual({
      roleName: WEB_READER_ROLE,
      isSuperuser: false,
      writableTables: [],
      readablePrivateTables: [],
    });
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
