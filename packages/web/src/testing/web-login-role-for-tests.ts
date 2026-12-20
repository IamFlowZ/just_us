/**
 * A login role for integration tests: a member of justus_web_reader with its own name and password,
 * so tests never touch the developer's `justus_web` role (roles are cluster-wide).
 */
import { quotePostgresIdentifier } from '@just-us/db';
import type pg from 'pg';
import { ensureWebLoginRole, type WebLoginRoleCredentials } from '../../scripts/web-login-role.js';

/** Longest Postgres identifier (NAMEDATALEN - 1 bytes); a longer role name is silently truncated. */
const POSTGRES_MAX_IDENTIFIER_LENGTH = 63;
/** A test role prefix: what `ensureWebLoginRole` accepts, minus the room the process id needs. */
const TEST_ROLE_PREFIX_PATTERN = /^[a-z_][a-z0-9_]*$/;

/**
 * `<prefix>_<process id>`: a test login role name no other process uses. Roles are cluster-wide, so
 * a fixed name let the same suite in another worktree (or a concurrent run) drop the role in its
 * `afterAll` while this process was still building against it (2026-12-20). Vitest runs each file in
 * a worker process and one file at a time per worker, so a process id is unique among the files
 * running at once. Throws `RangeError` for a prefix that is not a lower-case identifier or a name
 * Postgres would truncate.
 */
export function buildPerProcessTestRoleName(prefix: string, processId: number): string {
  if (!TEST_ROLE_PREFIX_PATTERN.test(prefix)) {
    throw new RangeError(
      `A test role prefix is a lower-case identifier ([a-z_][a-z0-9_]*), got ${JSON.stringify(prefix)}`,
    );
  }
  if (!Number.isSafeInteger(processId) || processId < 0) {
    throw new RangeError(`A process id is a non-negative integer, got ${processId}`);
  }
  const roleName = `${prefix}_${processId}`;
  if (roleName.length > POSTGRES_MAX_IDENTIFIER_LENGTH) {
    throw new RangeError(
      `Test role name ${roleName} is longer than ${POSTGRES_MAX_IDENTIFIER_LENGTH} characters; shorten the prefix`,
    );
  }
  return roleName;
}

/** Credentials of a per-process test login role (`buildPerProcessTestRoleName` for this process). */
export function perProcessTestWebLoginRole(
  prefix: string,
  password: string,
): WebLoginRoleCredentials {
  return { roleName: buildPerProcessTestRoleName(prefix, process.pid), password };
}

/** The default test login role (per process; see `buildPerProcessTestRoleName`). */
export const TEST_WEB_LOGIN_ROLE: WebLoginRoleCredentials = perProcessTestWebLoginRole(
  'justus_web_m2_04_integration',
  'integration-only-password-7f3a',
);

/** The read-model suite's own login role, so it never drops a role another suite is using. */
export const READ_MODEL_TEST_WEB_LOGIN_ROLE: WebLoginRoleCredentials = perProcessTestWebLoginRole(
  'justus_web_m2_05_integration',
  'integration-only-password-5c1e',
);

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
