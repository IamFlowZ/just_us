/**
 * The real login `just subscribe-role` makes, against Postgres: what it can do, what it cannot, and
 * which other roles the assertion refuses (M4-02 §7.2). Then one webhook, end to end as that role.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { quotePostgresIdentifier, subscribers } from '@just-us/db';
import { resolveTestDatabaseConnectionString, useTestDatabase } from '@just-us/db/testing';
import { readPostmarkFixture } from '@just-us/mail/testing';
import { createLogger, createSecret, systemClock } from '@just-us/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ensureLoginRole,
  ensureWebLoginRole,
  SUBSCRIBER_WRITER_LOGIN,
} from '../../scripts/web-login-role.js';
import {
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from '../testing/web-login-role-for-tests.js';
import { WebSubscriberDatabaseUnavailableError, WebSubscriberRoleInvalidError } from './errors.js';
import { handlePostmarkWebhook } from './postmark-webhook/handle-postmark-webhook.js';
import { createSubscriberDatabase } from './subscriber-database.js';

const execFileAsync = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('../../scripts/create-subscribe-role.ts', import.meta.url));
const WRITER = perProcessTestWebLoginRole('justus_sub_m4_02', 'integration-only-password-m402');
const READER = perProcessTestWebLoginRole('justus_web_m4_02', 'integration-only-password-m402');
const OWNER_URL = resolveTestDatabaseConnectionString();
const ignorePoolError = (): void => undefined;

describe('the subscriber writer role', () => {
  const testDatabase = useTestDatabase();

  const urlFor = (credentials: typeof WRITER): string => {
    const url = new URL(OWNER_URL);
    url.username = credentials.roleName;
    url.password = credentials.password;
    return url.toString();
  };
  const connect = (credentials: typeof WRITER) =>
    createSubscriberDatabase(
      createSecret('SUBSCRIBE_DATABASE_URL', urlFor(credentials)),
      ignorePoolError,
    );
  const runScript = async (subscribeUrl: string) => {
    const environment = {
      PATH: process.env['PATH'] ?? '',
      DATABASE_URL: OWNER_URL,
      SUBSCRIBE_DATABASE_URL: subscribeUrl,
    };
    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        ['--conditions=development', '--import', 'tsx', SCRIPT],
        { env: environment, timeout: 60_000 },
      );
      return { code: 0, output: stdout + stderr };
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string };
      return { code: failed.code, output: failed.stdout + failed.stderr };
    }
  };

  beforeAll(async () => {
    const client = await testDatabase.pool.connect();
    try {
      await ensureLoginRole(client, WRITER, SUBSCRIBER_WRITER_LOGIN);
      await ensureWebLoginRole(client, READER);
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    await dropTestWebLoginRole(testDatabase.pool, WRITER);
    await dropTestWebLoginRole(testDatabase.pool, READER);
  });

  it('passes the assertion, writes subscribers, and cannot delete or touch sends', async () => {
    const handle = await connect(WRITER);
    try {
      await handle.db
        .insert(subscribers)
        .values({ email: 'resident@example.invalid', unsubscribeToken: randomUUID() });
      for (const statement of [
        'delete from subscribers',
        'truncate subscribers cascade',
        'select 1 from sends',
        "update sends set status = 'sent'",
        'select 1 from bills',
      ]) {
        await expect(handle.pool.query(statement), statement).rejects.toThrow(/permission denied/);
      }
    } finally {
      await handle.close();
    }
  });

  it('refuses the owner and the read-only login', async () => {
    const asOwner = createSubscriberDatabase(
      createSecret('SUBSCRIBE_DATABASE_URL', OWNER_URL),
      ignorePoolError,
    );
    await expect(asOwner).rejects.toBeInstanceOf(WebSubscriberRoleInvalidError);
    await expect(connect(READER)).rejects.toThrow(/lacks INSERT on subscribers/);
  });

  it('refuses one grant too many', async () => {
    const role = quotePostgresIdentifier(WRITER.roleName);
    await testDatabase.pool.query(`grant select on sends to ${role}`);
    try {
      await expect(connect(WRITER)).rejects.toThrow(/can read the private table sends/);
    } finally {
      await testDatabase.pool.query(`revoke select on sends from ${role}`);
    }
  });

  it.each(['SELECT', 'INSERT', 'UPDATE'])(
    'refuses a role without %s on one writer table, even with it on a column',
    async (privilege) => {
      const query = (statement: string) => testDatabase.pool.query(statement);
      const group = 'justus_subscriber_writer';
      await query(`revoke ${privilege} on magic_link_tokens from ${group}`);
      await query(`grant ${privilege} (id) on magic_link_tokens to ${group}`);
      try {
        await expect(connect(WRITER)).rejects.toThrow(`lacks ${privilege} on magic_link_tokens`);
      } finally {
        await query(`revoke ${privilege} (id) on magic_link_tokens from ${group}`);
        await query(`grant ${privilege} on magic_link_tokens to ${group}`);
      }
      await (await connect(WRITER)).close();
    },
  );

  it.each(['DELETE', 'TRUNCATE'])('refuses a role with %s on a writer table', async (privilege) => {
    const role = quotePostgresIdentifier(WRITER.roleName);
    await testDatabase.pool.query(`grant ${privilege} on subscribers to ${role}`);
    try {
      await expect(connect(WRITER)).rejects.toThrow(/can delete from or truncate subscribers/);
    } finally {
      await testDatabase.pool.query(`revoke ${privilege} on subscribers from ${role}`);
    }
  });

  it('an unknown password is an unavailable database, without credentials in the message', async () => {
    const error = await connect({ ...WRITER, password: 'wrong-password-m402' }).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(WebSubscriberDatabaseUnavailableError);
    expect(String(error)).not.toContain('wrong-password-m402');
  });

  it('just subscribe-role is repeatable and never prints the password', async () => {
    expect(await runScript(urlFor(WRITER))).toEqual({
      code: 0,
      output: `subscribe role ${WRITER.roleName} ready (updated)\n`,
    });
  });

  it('just subscribe-role refuses the read-only login and the owner', async () => {
    const reader = await runScript(urlFor(READER));
    expect(reader.code).toBe(1);
    expect(reader.output).toContain('SUBSCRIBE_DATABASE_URL');
    expect(reader.output).toContain('already belongs to justus_web_reader');
    const owner = await runScript(OWNER_URL);
    expect(owner.code).toBe(1);
    expect(owner.output).toContain('is the owner');
  });

  it('a documented bounce, posted to the handler, stops the subscriber', async () => {
    await testDatabase.db.insert(subscribers).values({
      email: 'Resident@example.invalid',
      unsubscribeToken: randomUUID(),
      status: 'active',
      confirmedAt: new Date('2026-01-01T00:00:00Z'),
    });
    const handle = await connect(WRITER);
    const lines: string[] = [];
    const send = () =>
      handlePostmarkWebhook(
        () => ({
          logger: createLogger({
            level: 'trace',
            destination: { write: (line: string): void => void lines.push(line) },
          }),
          clock: systemClock,
          mail: {
            credentials: {
              POSTMARK_WEBHOOK_USERNAME: createSecret('POSTMARK_WEBHOOK_USERNAME', 'postmark'),
              POSTMARK_WEBHOOK_PASSWORD: createSecret('POSTMARK_WEBHOOK_PASSWORD', 'right'),
            },
            database: async () => handle.db,
          },
        }),
        new Request('http://127.0.0.1/hooks/postmark', {
          method: 'POST',
          headers: { authorization: `Basic ${btoa('postmark:right')}` },
          body: JSON.stringify(readPostmarkFixture('documentation/webhook-bounce')),
        }),
      );
    try {
      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(200);
    } finally {
      await handle.close();
    }
    expect(lines.map((line) => (JSON.parse(line) as { outcome: string }).outcome)).toEqual([
      'applied',
      'unchanged',
    ]);
    expect(lines.join('')).not.toMatch(/resident@/i);
    const rows = await testDatabase.db.select().from(subscribers);
    expect(rows).toMatchObject([{ status: 'bounced', suppressionReason: 'HardBounce' }]);
  });
});
