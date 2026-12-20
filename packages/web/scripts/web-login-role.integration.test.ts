/**
 * ensureWebLoginRole against Postgres (review fixes): it never takes over a privileged role, a role
 * that owns objects, or the reader group; a failure anywhere leaves nothing behind; the retry after
 * a concurrent CREATE still applies the same refusals.
 */
import { quotePostgresIdentifier, WEB_READER_ROLE } from '@just-us/db';
import { resolveTestDatabaseConnectionString, useTestDatabase } from '@just-us/db/testing';
import { hasErrorCode } from '@just-us/shared';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES } from '../src/server/errors.js';
import { buildPerProcessTestRoleName } from '../src/testing/web-login-role-for-tests.js';
import {
  ensureWebLoginRole,
  type RoleStatementClient,
  type WebLoginRoleCredentials,
} from './web-login-role.js';

/** Per process: roles are cluster-wide, so another worktree's run never drops these. */
const ROLE_PREFIX = `${buildPerProcessTestRoleName('justus_web_m2_04_fix', process.pid)}_`;
const PASSWORD = 'fix-pass-secret-91c2';
const OWNED_TABLE = 'm2_04_fix_owned_probe';

const credentialsFor = (suffix: string): WebLoginRoleCredentials => ({
  roleName: `${ROLE_PREFIX}${suffix}`,
  password: PASSWORD,
});

interface RoleFacts {
  readonly rolcanlogin: boolean;
  readonly rolcreatedb: boolean;
  readonly isReaderMember: boolean;
}

describe('ensureWebLoginRole refusals and atomicity', () => {
  const testDatabase = useTestDatabase();
  const createdRoles = new Set<string>();

  afterAll(async () => {
    await testDatabase.pool.query(`drop table if exists ${quotePostgresIdentifier(OWNED_TABLE)}`);
    for (const role of createdRoles) {
      await testDatabase.pool.query(`drop role if exists ${quotePostgresIdentifier(role)}`);
    }
  });

  async function createRole(name: string, attributes: string): Promise<void> {
    createdRoles.add(name);
    await testDatabase.pool.query(`drop role if exists ${quotePostgresIdentifier(name)}`);
    await testDatabase.pool.query(`create role ${quotePostgresIdentifier(name)} ${attributes}`);
  }

  async function factsOf(name: string): Promise<RoleFacts | undefined> {
    const result = await testDatabase.pool.query<RoleFacts>(
      `select r.rolcanlogin, r.rolcreatedb, pg_has_role(r.oid, $2, 'MEMBER') as "isReaderMember"
         from pg_roles r where r.rolname = $1`,
      [name, WEB_READER_ROLE],
    );
    return result.rows[0];
  }

  async function withClient<T>(use: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await testDatabase.pool.connect();
    try {
      return await use(client);
    } finally {
      client.release();
    }
  }

  async function refusal(
    credentials: WebLoginRoleCredentials,
    wrap: (client: pg.PoolClient) => RoleStatementClient = (client) => client,
  ): Promise<unknown> {
    return withClient((client) => ensureWebLoginRole(wrap(client), credentials)).catch(
      (error: unknown) => error,
    );
  }

  /** Answers the existing-role lookup for `roleName` with no rows, once: a concurrent CREATE. */
  function hidingRoleOnce(client: pg.PoolClient, roleName: string): RoleStatementClient {
    let hidden = false;
    return {
      query: async (text, values) => {
        if (
          !hidden &&
          text.includes('from pg_roles r where r.rolname') &&
          values?.[0] === roleName
        ) {
          hidden = true;
          return { rows: [], rowCount: 0 };
        }
        return client.query(text, values);
      },
    };
  }

  it('refuses an existing CREATEDB role and leaves it exactly as it was', async () => {
    const credentials = credentialsFor('createdb');
    await createRole(credentials.roleName, 'nologin createdb');
    const error = await refusal(credentials);
    expect(hasErrorCode(error, WEB_ERROR_CODES.WEB_ROLE_SCRIPT_INVALID_URL)).toBe(true);
    expect(String(error)).toContain('CREATEDB');
    expect(String(error)).not.toContain(PASSWORD);
    expect(await factsOf(credentials.roleName)).toEqual({
      rolcanlogin: false,
      rolcreatedb: true,
      isReaderMember: false,
    });
  });

  it('refuses an existing role that owns a table', async () => {
    const credentials = credentialsFor('owner');
    await createRole(credentials.roleName, 'nologin');
    await testDatabase.pool.query(`drop table if exists ${quotePostgresIdentifier(OWNED_TABLE)}`);
    await testDatabase.pool.query(
      `create table ${quotePostgresIdentifier(OWNED_TABLE)} (id integer)`,
    );
    await testDatabase.pool.query(
      `alter table ${quotePostgresIdentifier(OWNED_TABLE)} owner to ${quotePostgresIdentifier(credentials.roleName)}`,
    );
    const error = await refusal(credentials);
    expect(String(error)).toContain('owns database objects');
    expect((await factsOf(credentials.roleName))?.rolcanlogin).toBe(false);
  });

  it('refuses the reader group role and leaves it NOLOGIN', async () => {
    const error = await refusal({ roleName: WEB_READER_ROLE, password: PASSWORD });
    expect(hasErrorCode(error, WEB_ERROR_CODES.WEB_ROLE_SCRIPT_INVALID_URL)).toBe(true);
    expect((await factsOf(WEB_READER_ROLE))?.rolcanlogin).toBe(false);
  });

  it('rolls the new role back when the GRANT fails: nothing is left behind', async () => {
    const credentials = credentialsFor('grant_fails');
    createdRoles.add(credentials.roleName);
    await testDatabase.pool.query(
      `drop role if exists ${quotePostgresIdentifier(credentials.roleName)}`,
    );
    const error = await refusal(credentials, (client) => ({
      query: async (text, values) => {
        if (text.startsWith('GRANT')) {
          throw new Error('planted GRANT failure');
        }
        return client.query(text, values);
      },
    }));
    expect(String(error)).toContain('planted GRANT failure');
    expect(await factsOf(credentials.roleName)).toBeUndefined();
  });

  it('after a concurrent CREATE (duplicate_object), updates an unprivileged role', async () => {
    const credentials = credentialsFor('raced');
    await createRole(credentials.roleName, 'nologin');
    const outcome = await withClient((client) =>
      ensureWebLoginRole(hidingRoleOnce(client, credentials.roleName), credentials),
    );
    expect(outcome).toBe('updated');
    expect(await factsOf(credentials.roleName)).toEqual({
      rolcanlogin: true,
      rolcreatedb: false,
      isReaderMember: true,
    });
  });

  it('after a concurrent CREATE, still refuses a privileged role', async () => {
    const credentials = credentialsFor('raced_privileged');
    await createRole(credentials.roleName, 'nologin createrole');
    const error = await refusal(credentials, (client) =>
      hidingRoleOnce(client, credentials.roleName),
    );
    expect(String(error)).toContain('CREATEROLE');
    expect((await factsOf(credentials.roleName))?.rolcanlogin).toBe(false);
  });

  it('creates a fresh role as a reader member, and a second run updates it', async () => {
    const credentials = credentialsFor('fresh');
    createdRoles.add(credentials.roleName);
    await testDatabase.pool.query(
      `drop role if exists ${quotePostgresIdentifier(credentials.roleName)}`,
    );
    expect(await withClient((client) => ensureWebLoginRole(client, credentials))).toBe('created');
    expect(await withClient((client) => ensureWebLoginRole(client, credentials))).toBe('updated');
    expect((await factsOf(credentials.roleName))?.isReaderMember).toBe(true);
  });

  it('stores a SCRAM verifier, logs in with the password, and never sends the password (M2-10)', async () => {
    const credentials = credentialsFor('scram');
    createdRoles.add(credentials.roleName);
    await testDatabase.pool.query(
      `drop role if exists ${quotePostgresIdentifier(credentials.roleName)}`,
    );
    const sent: string[] = [];
    const recording = (client: pg.PoolClient): RoleStatementClient => ({
      query: async (text, values) => {
        sent.push(text, ...(values ?? []).map((value) => String(value)));
        return client.query(text, values);
      },
    });
    expect(await withClient((client) => ensureWebLoginRole(recording(client), credentials))).toBe(
      'created',
    );
    expect(sent.some((entry) => entry.includes(credentials.password))).toBe(false);
    expect(sent.some((entry) => entry.includes('SCRAM-SHA-256$4096:'))).toBe(true);

    const stored = await testDatabase.pool.query<{ rolpassword: string }>(
      'select rolpassword from pg_authid where rolname = $1',
      [credentials.roleName],
    );
    expect(stored.rows[0]?.rolpassword).toMatch(/^SCRAM-SHA-256\$4096:/);

    const loginUrl = new URL(resolveTestDatabaseConnectionString());
    loginUrl.username = credentials.roleName;
    loginUrl.password = encodeURIComponent(credentials.password);
    const login = new pg.Client({ connectionString: loginUrl.toString() });
    await login.connect();
    try {
      const whoAmI = await login.query<{ current_user: string }>('select current_user');
      expect(whoAmI.rows[0]?.current_user).toBe(credentials.roleName);
    } finally {
      await login.end();
    }
  });
});
