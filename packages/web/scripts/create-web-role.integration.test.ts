/**
 * `just web-role` against Postgres: idempotent (create, then update), the role can log in and read
 * public tables but not private ones, the owner's user is refused, and the password is never printed.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createDatabase } from '@just-us/db';
import { resolveTestDatabaseConnectionString, useTestDatabase } from '@just-us/db/testing';
import { afterAll, describe, expect, it } from 'vitest';
import {
  dropTestWebLoginRole,
  TEST_WEB_LOGIN_ROLE,
} from '../src/testing/web-login-role-for-tests.js';
import { ensureWebLoginRole } from './web-login-role.js';

const execFileAsync = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('./create-web-role.ts', import.meta.url));

interface ScriptRun {
  readonly code: number;
  readonly output: string;
}

async function runScript(environment: Readonly<Record<string, string>>): Promise<ScriptRun> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--conditions=development', '--import', 'tsx', SCRIPT],
      { env: { PATH: process.env['PATH'] ?? '', ...environment }, timeout: 60_000 },
    );
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, output: failed.stdout + failed.stderr };
  }
}

function asRole(ownerUrl: string, role: string, password: string): string {
  const url = new URL(ownerUrl);
  url.username = role;
  url.password = password;
  return url.toString();
}

describe('just web-role (create-web-role.ts)', () => {
  const testDatabase = useTestDatabase();
  const ownerUrl = resolveTestDatabaseConnectionString();
  const webUrl = asRole(ownerUrl, TEST_WEB_LOGIN_ROLE.roleName, TEST_WEB_LOGIN_ROLE.password);

  afterAll(async () => {
    await dropTestWebLoginRole(testDatabase.pool);
  });

  it('creates the role, then updates it on a second run, never printing the password', async () => {
    await dropTestWebLoginRole(testDatabase.pool);
    const first = await runScript({ DATABASE_URL: ownerUrl, WEB_DATABASE_URL: webUrl });
    const second = await runScript({ DATABASE_URL: ownerUrl, WEB_DATABASE_URL: webUrl });
    expect(first).toEqual({
      code: 0,
      output: `web role ${TEST_WEB_LOGIN_ROLE.roleName} ready (created)\n`,
    });
    expect(second).toEqual({
      code: 0,
      output: `web role ${TEST_WEB_LOGIN_ROLE.roleName} ready (updated)\n`,
    });
  });

  it('gives a role that logs in, reads public tables and is refused private ones', async () => {
    const client = await testDatabase.pool.connect();
    try {
      await ensureWebLoginRole(client, TEST_WEB_LOGIN_ROLE);
    } finally {
      client.release();
    }
    const web = createDatabase({ connectionString: webUrl, maxConnections: 1 });
    try {
      await expect(web.pool.query('select count(*) from ingest_runs')).resolves.toBeDefined();
      await expect(web.pool.query('select count(*) from subscribers')).rejects.toThrow(
        /permission denied/,
      );
      await expect(web.pool.query('delete from bills')).rejects.toThrow(/permission denied/);
    } finally {
      await web.close();
    }
  });

  it('refuses a WEB_DATABASE_URL whose user is the owner, without printing its password', async () => {
    const ownerAsWeb = asRole(ownerUrl, new URL(ownerUrl).username, 'not-the-real-one-42');
    const run = await runScript({ DATABASE_URL: ownerUrl, WEB_DATABASE_URL: ownerAsWeb });
    expect(run.code).toBe(1);
    expect(run.output).toContain('WEB_ROLE_SCRIPT_INVALID_URL');
    expect(run.output).not.toContain('not-the-real-one-42');
    expect(run.output).not.toMatch(/postgres(ql)?:\/\//);
  });
});
