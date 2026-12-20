/**
 * A login role for integration tests: a member of justus_web_reader with its own name and password,
 * so tests never touch the developer's `justus_web` role (roles are cluster-wide).
 */
import { quotePostgresIdentifier } from '@just-us/db';
import type pg from 'pg';
import { ensureWebLoginRole, type WebLoginRoleCredentials } from '../../scripts/web-login-role.js';

export const TEST_WEB_LOGIN_ROLE: WebLoginRoleCredentials = {
  roleName: 'justus_web_m2_04_integration',
  password: 'integration-only-password-7f3a',
};

/** The read-model suite's own login role, so it never drops a role another suite is using. */
export const READ_MODEL_TEST_WEB_LOGIN_ROLE: WebLoginRoleCredentials = {
  roleName: 'justus_web_m2_05_integration',
  password: 'integration-only-password-5c1e',
};

/**
 * Creates (or updates) a test login role; returns a connection string as that role. Suites that run
 * a server for a while pass their own credentials, so another file's cleanup cannot drop the role
 * under them (roles are cluster-wide).
 */
export async function createTestWebLoginRole(
  pool: pg.Pool,
  ownerConnectionString: string,
  credentials: WebLoginRoleCredentials = TEST_WEB_LOGIN_ROLE,
): Promise<string> {
  const client = await pool.connect();
  try {
    await ensureWebLoginRole(client, credentials);
  } finally {
    client.release();
  }
  const url = new URL(ownerConnectionString);
  url.username = encodeURIComponent(credentials.roleName);
  url.password = encodeURIComponent(credentials.password);
  return url.toString();
}

/** Drops a test login role (a cluster object the test created; test cleanup). */
export async function dropTestWebLoginRole(
  pool: pg.Pool,
  credentials: WebLoginRoleCredentials = TEST_WEB_LOGIN_ROLE,
): Promise<void> {
  await pool.query(`drop role if exists ${quotePostgresIdentifier(credentials.roleName)}`);
}
