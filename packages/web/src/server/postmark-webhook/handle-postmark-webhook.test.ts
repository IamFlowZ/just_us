/** Every row of M4-02 §4.3's table that needs no database. Bodies are documentation examples. */
import { readPostmarkFixture } from '@just-us/mail/testing';
import { createLogger, createSecret } from '@just-us/shared';
import { describe, expect, it, vi } from 'vitest';
import { MailEnvironmentPartialError } from '../errors.js';
import { handlePostmarkWebhook, WEBHOOK_BODY_LIMIT_BYTES } from './handle-postmark-webhook.js';
import { describeWebhookError } from './webhook-log.js';
import type { WebhookMailServices, WebhookServices } from './webhook-services.js';

const USERNAME = 'postmark';
const PASSWORD = 'webhook-password-of-this-test';
const ADDRESS = 'resident@example.invalid';
const BOUNCE = readPostmarkFixture('documentation/webhook-bounce') as Record<string, unknown>;

const basic = (username: string, password: string): string =>
  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
const RIGHT = basic(USERNAME, PASSWORD);

interface PostOptions {
  readonly authorization?: string | null;
  readonly method?: string;
  readonly database?: WebhookMailServices['database'];
  readonly isConfigured?: boolean;
}

async function post(body: string, options: PostOptions = {}) {
  const lines: string[] = [];
  const database = vi.fn(
    options.database ?? (() => Promise.reject(new Error('the database was not expected'))),
  );
  const services: WebhookServices = {
    logger: createLogger({
      level: 'trace',
      destination: { write: (line: string): void => void lines.push(line) },
    }),
    clock: { now: () => 0 },
    mail:
      options.isConfigured === false
        ? null
        : {
            credentials: {
              POSTMARK_WEBHOOK_USERNAME: createSecret('POSTMARK_WEBHOOK_USERNAME', USERNAME),
              POSTMARK_WEBHOOK_PASSWORD: createSecret('POSTMARK_WEBHOOK_PASSWORD', PASSWORD),
            },
            database,
          },
  };
  const authorization = options.authorization === undefined ? RIGHT : options.authorization;
  const method = options.method ?? 'POST';
  const response = await handlePostmarkWebhook(
    () => services,
    new Request('http://127.0.0.1/hooks/postmark', {
      method,
      headers: {
        'content-type': 'application/json',
        ...(authorization === null ? {} : { authorization }),
      },
      ...(method === 'GET' ? {} : { body }),
    }),
  );
  expect(await response.text()).toBe('');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain(ADDRESS);
  expect(lines[0]).not.toContain(PASSWORD);
  return {
    status: response.status,
    databaseCalls: database.mock.calls.length,
    log: JSON.parse(lines[0] ?? '{}') as Record<string, unknown>,
  };
}

describe('handlePostmarkWebhook', () => {
  it.each([
    ['no header', null],
    ['a wrong password', basic(USERNAME, 'wrong')],
    ['a wrong user name', basic('someone', PASSWORD)],
    ['the password alone', `Basic ${Buffer.from(PASSWORD).toString('base64')}`],
    ['another scheme', `Bearer ${PASSWORD}`],
    ['empty credentials', basic('', '')],
    ['a longer password', basic(USERNAME, `${PASSWORD}x`)],
  ])('%s: 401, and the body is not used', async (_name, authorization) => {
    const { status, databaseCalls, log } = await post(JSON.stringify(BOUNCE), { authorization });
    expect(status).toBe(401);
    expect(databaseCalls).toBe(0);
    expect(log).toMatchObject({ outcome: 'bad-credentials', recordType: null, httpStatus: 401 });
  });

  it.each([
    ['not JSON', `{"Email":"${ADDRESS}"`, 'not-an-event', null],
    ['no RecordType', JSON.stringify({ Email: ADDRESS }), 'not-an-event', null],
    [
      'a known event in another shape',
      JSON.stringify({ ...BOUNCE, Inactive: 'yes' }),
      'unexpected-shape',
      'Bounce',
    ],
  ])('%s: 422', async (_name, body, outcome, recordType) => {
    const { status, log } = await post(body);
    expect(status).toBe(422);
    expect(log).toMatchObject({ outcome, recordType });
  });

  it('413 over 16 KiB, whether or not the length is declared', async () => {
    const body = JSON.stringify({ ...BOUNCE, Content: 'x'.repeat(WEBHOOK_BODY_LIMIT_BYTES) });
    expect((await post(body)).status).toBe(413);
  });

  it.each([
    ['a soft bounce', { ...BOUNCE, Type: 'SoftBounce', Inactive: false }, 'Bounce'],
    ['a delivery', { RecordType: 'Delivery', Recipient: ADDRESS }, 'Delivery'],
    ['an address as the type', { RecordType: ADDRESS }, 'other'],
  ])('%s: 200, and no database', async (_name, payload, recordType) => {
    const { status, databaseCalls, log } = await post(JSON.stringify(payload));
    expect(status).toBe(200);
    expect(databaseCalls).toBe(0);
    expect(log).toMatchObject({ outcome: 'ignored', recordType });
  });

  it('503 when the database is down, logging the name and code only', async () => {
    const failure = Object.assign(new Error(`failed for ${ADDRESS}`), { code: 'ECONNREFUSED' });
    const { status, log } = await post(JSON.stringify(BOUNCE), {
      database: () => Promise.reject(failure),
    });
    expect(status).toBe(503);
    expect(log).toMatchObject({
      outcome: 'failed',
      errorName: 'Error',
      errorCode: 'ECONNREFUSED',
    });
  });

  it('404 when mail is not configured, and for a GET', async () => {
    expect((await post('{}', { isConfigured: false })).status).toBe(404);
    expect((await post('', { method: 'GET' })).status).toBe(404);
  });

  it('a half-set environment is logged by its code and the missing names', () => {
    expect(
      describeWebhookError(new MailEnvironmentPartialError(['SUBSCRIBE_FORM_SECRET'])),
    ).toEqual({
      errorName: 'MailEnvironmentPartialError',
      errorCode: 'MAIL_ENV_PARTIAL',
      missingVariables: ['SUBSCRIBE_FORM_SECRET'],
    });
  });

  it('503 when the environment is half set, without throwing', async () => {
    const response = await handlePostmarkWebhook(
      () => {
        throw new Error('bad environment');
      },
      new Request('http://127.0.0.1/hooks/postmark', { method: 'POST', body: '{}' }),
    );
    expect(response.status).toBe(503);
  });
});
