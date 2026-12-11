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

/** Creates (or updates) the test login role; returns a connection string as that role. */
export async function createTestWebLoginRole(
  pool: pg.Pool,
  ownerConnectionString: string,
): Promise<string> {
  const client = await pool.connect();
  try {
    await ensureWebLoginRole(client, TEST_WEB_LOGIN_ROLE);
  } finally {
    client.release();
  }
  const url = new URL(ownerConnectionString);
  url.username = encodeURIComponent(TEST_WEB_LOGIN_ROLE.roleName);
  url.password = encodeURIComponent(TEST_WEB_LOGIN_ROLE.password);
  return url.toString();
}

/** Drops the test login role (a cluster object the test created; test cleanup). */
export async function dropTestWebLoginRole(pool: pg.Pool): Promise<void> {
  await pool.query(`drop role if exists ${quotePostgresIdentifier(TEST_WEB_LOGIN_ROLE.roleName)}`);
}
