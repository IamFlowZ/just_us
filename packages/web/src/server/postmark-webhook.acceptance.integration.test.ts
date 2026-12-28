/**
 * Tester's webhook checks, end to end as the real writer login (M4-02 §4.3): replays, a terminal
 * complaint, extra fields, unknown events, a half-set environment, and no `@` in any log line. Bodies
 * are the documentation examples with the recipient swapped; the complaint one is synthetic.
 */
import { subscribers } from '@just-us/db';
import { resolveTestDatabaseConnectionString, useTestDatabase } from '@just-us/db/testing';
import { readPostmarkFixture } from '@just-us/mail/testing';
import { createLogger, createSecret, systemClock } from '@just-us/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureLoginRole, SUBSCRIBER_WRITER_LOGIN } from '../../scripts/web-login-role.js';
import {
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from '../testing/web-login-role-for-tests.js';
import { loadMailEnvironment, MAIL_ENVIRONMENT_VARIABLES } from './mail-environment.js';
import { handlePostmarkWebhook } from './postmark-webhook/handle-postmark-webhook.js';
import { createWebhookServices } from './postmark-webhook/webhook-services.js';
import { createSubscriberDatabase } from './subscriber-database.js';

const EMAIL = 'resident@example.invalid';
const PASSWORD = 'tester-webhook-password-0001';
const WRITER = perProcessTestWebLoginRole('justus_sub_m4_02_t', 'integration-only-password-t402');
const AUTHORIZATION = `Basic ${Buffer.from(`postmark:${PASSWORD}`).toString('base64')}`;
const CONFIRMED_AT = new Date('2026-10-01T00:00:00Z');

const fixture = (name: Parameters<typeof readPostmarkFixture>[0]): Record<string, unknown> =>
  readPostmarkFixture(name) as Record<string, unknown>;
const BOUNCE = { ...fixture('documentation/webhook-bounce'), Email: EMAIL };
const COMPLAINT = { ...fixture('synthetic/webhook-spam-complaint'), Email: EMAIL };
const CHANGE = { ...fixture('documentation/webhook-subscription-change'), Recipient: EMAIL };
const UNSUBSCRIBE = {
  ...CHANGE,
  SuppressSending: true,
  SuppressionReason: 'ManualSuppression',
  Origin: 'Recipient',
  ChangedAt: '2026-11-05T10:00:00Z',
};
const REACTIVATE = {
  ...UNSUBSCRIBE,
  SuppressSending: false,
  SuppressionReason: null,
  ChangedAt: '2026-11-05T11:00:00Z',
};

describe('the webhook as the writer role', () => {
  const testDatabase = useTestDatabase();
  const lines: string[] = [];
  let close: () => Promise<void> = async () => undefined;
  let post: (body: unknown) => Promise<number> = async () => 0;

  beforeAll(async () => {
    const client = await testDatabase.pool.connect();
    try {
      await ensureLoginRole(client, WRITER, SUBSCRIBER_WRITER_LOGIN);
    } finally {
      client.release();
    }
    const url = new URL(resolveTestDatabaseConnectionString());
    url.username = WRITER.roleName;
    url.password = WRITER.password;
    const handle = await createSubscriberDatabase(
      createSecret('SUBSCRIBE_DATABASE_URL', url.toString()),
      () => undefined,
    );
    close = handle.close;
    const logger = createLogger({
      level: 'trace',
      destination: { write: (line: string): void => void lines.push(line) },
    });
    post = async (body) => {
      const response = await handlePostmarkWebhook(
        () => ({
          logger,
          clock: systemClock,
          mail: {
            credentials: {
              POSTMARK_WEBHOOK_USERNAME: createSecret('POSTMARK_WEBHOOK_USERNAME', 'postmark'),
              POSTMARK_WEBHOOK_PASSWORD: createSecret('POSTMARK_WEBHOOK_PASSWORD', PASSWORD),
            },
            database: async () => handle.db,
          },
        }),
        new Request('http://127.0.0.1/hooks/postmark', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: AUTHORIZATION },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
      );
      return response.status;
    };
  });

  afterAll(async () => {
    await close();
    await dropTestWebLoginRole(testDatabase.pool, WRITER);
  });

  const insert = async (email = EMAIL): Promise<void> => {
    await testDatabase.db.insert(subscribers).values({
      email,
      unsubscribeToken: `token-${email}`,
      status: 'active',
      confirmedAt: CONFIRMED_AT,
    });
  };
  const read = async (email = EMAIL) => {
    const [row] = await testDatabase.db
      .select()
      .from(subscribers)
      .where(eq(subscribers.email, email));
    return row;
  };

  it.each([
    ['a bounce', BOUNCE, 'bounced'],
    ['a complaint', COMPLAINT, 'complained'],
    ['an unsubscribe', UNSUBSCRIBE, 'unsubscribed'],
  ])('%s delivered three times writes once', async (_name, body, status) => {
    await insert();
    expect(await post(body)).toBe(200);
    const first = await read();
    expect(first).toMatchObject({ status, email: EMAIL });
    expect(first?.suppressionReason).not.toBeNull();
    expect(await post(body)).toBe(200);
    expect(await post(body)).toBe(200);
    expect(await read()).toEqual(first);
  });

  it('a recipient reactivation, replayed, stays active', async () => {
    await insert();
    await post(UNSUBSCRIBE);
    await post(REACTIVATE);
    const first = await read();
    expect(first).toMatchObject({ status: 'active', suppressionReason: null });
    expect(await post(REACTIVATE)).toBe(200);
    expect(await read()).toEqual(first);
  });

  it('complained is terminal', async () => {
    await insert();
    await post(COMPLAINT);
    const complained = await read();
    for (const later of [
      BOUNCE,
      { ...UNSUBSCRIBE, ChangedAt: '2027-01-01T00:00:00Z' },
      { ...REACTIVATE, ChangedAt: '2027-01-02T00:00:00Z' },
    ]) {
      expect(await post(later)).toBe(200);
    }
    expect(await read()).toEqual(complained);
  });

  it('matches the address whatever its case, and touches nobody else', async () => {
    await insert();
    await insert('neighbour@example.invalid');
    expect(await post({ ...BOUNCE, Email: 'RESIDENT@EXAMPLE.INVALID' })).toBe(200);
    expect((await read())?.status).toBe('bounced');
    expect((await read('neighbour@example.invalid'))?.status).toBe('active');
  });

  it('accepts extra fields and ignores an unknown RecordType', async () => {
    await insert();
    expect(await post({ RecordType: 'Open', Recipient: EMAIL })).toBe(200);
    expect(await post({ RecordType: EMAIL, Email: EMAIL })).toBe(200);
    expect((await read())?.status).toBe('active');
    expect(await post({ ...BOUNCE, Extra: { nested: EMAIL } })).toBe(200);
    expect((await read())?.status).toBe('bounced');
  });

  it.each([
    ['text that is not JSON', `resident@example.invalid {`],
    ['an array', [EMAIL]],
    ['null', 'null'],
    ['a bounce without Inactive', { RecordType: 'Bounce', Email: EMAIL }],
    ['a bounce with a malformed date', { ...BOUNCE, BouncedAt: '2026-13-45T99:00:00Z' }],
    ['a bounce with an empty date', { ...BOUNCE, BouncedAt: '' }],
    ['an unknown suppression reason', { ...UNSUBSCRIBE, SuppressionReason: EMAIL }],
  ])('refuses %s with 422 and writes nothing', async (_name, body) => {
    await insert();
    expect(await post(body)).toBe(422);
    expect((await read())?.status).toBe('active');
  });

  it('has written no `@` to the log', () => {
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.join('')).not.toContain('@');
  });
});

describe('a half-set mail environment', () => {
  const COMPLETE: Readonly<Record<string, string>> = {
    POSTMARK_SERVER_TOKEN: 'synthetic-token-value-0001',
    POSTMARK_WEBHOOK_USERNAME: 'synthetic-user-name',
    POSTMARK_WEBHOOK_PASSWORD: PASSWORD,
    SUBSCRIBE_DATABASE_URL: 'postgres://synthetic:synthetic-db-password@127.0.0.1:1/x',
    SUBSCRIBE_FORM_SECRET: 'synthetic-form-secret-0123456789abcdef',
  };

  it.each(MAIL_ENVIRONMENT_VARIABLES)('without %s: named, no value shown, 503', async (missing) => {
    const source = { ...COMPLETE, [missing]: '' };
    let message = '';
    try {
      loadMailEnvironment(source);
    } catch (error) {
      message = `${(error as Error).message} ${JSON.stringify(error)}`;
    }
    expect(message).toContain(missing);
    for (const value of Object.values(COMPLETE)) {
      expect(message).not.toContain(value);
    }
    const response = await handlePostmarkWebhook(
      () => createWebhookServices(source),
      new Request('http://127.0.0.1/hooks/postmark', { method: 'POST', body: '{}' }),
    );
    expect(response.status).toBe(503);
  });
});

describe('the login `just subscribe-role` makes', () => {
  const testDatabase = useTestDatabase();
  const role = perProcessTestWebLoginRole('justus_sub_m4_02_g', 'integration-only-password-g402');

  beforeAll(async () => {
    const client = await testDatabase.pool.connect();
    try {
      await ensureLoginRole(client, role, SUBSCRIBER_WRITER_LOGIN);
      await ensureLoginRole(client, role, SUBSCRIBER_WRITER_LOGIN);
    } finally {
      client.release();
    }
  });
  afterAll(async () => {
    await dropTestWebLoginRole(testDatabase.pool, role);
  });

  it('holds SELECT, INSERT and UPDATE on three tables and no other table or column right', async () => {
    const tables = await testDatabase.pool.query<{ held: string }>(
      `select c.relname || ' ' || p.name as held
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as p(name)
        where n.nspname not in ('pg_catalog', 'information_schema') and c.relkind in ('r','v','m','p','f')
          and (has_table_privilege($1, c.oid, p.name)
            or (p.name in ('SELECT','INSERT','UPDATE','REFERENCES')
                and has_any_column_privilege($1, c.oid, p.name)))
        order by 1`,
      [role.roleName],
    );
    expect(tables.rows.map((row) => row.held)).toEqual(
      ['magic_link_tokens', 'subscriber_districts', 'subscribers'].flatMap((table) =>
        ['INSERT', 'SELECT', 'UPDATE'].map((privilege) => `${table} ${privilege}`),
      ),
    );
    const schemas = await testDatabase.pool.query(
      `select nspname from pg_namespace
        where nspname not like 'pg\\_%' and has_schema_privilege($1, oid, 'CREATE')`,
      [role.roleName],
    );
    expect(schemas.rows).toEqual([]);
  });
});
