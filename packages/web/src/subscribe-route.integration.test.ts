/**
 * The digest sign-up as deployed (M4-01 §8): the fixture build behind the real server, the real writer
 * login, and an outbox file instead of Postmark. A resident's whole path runs over HTTP, then the
 * server's entire output and every stored row are scanned for the canaries sent through it.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { magicLinkTokens, seedAll, subscriberDistricts, subscribers } from '@just-us/db';
import { truncateAllTables, useFreshTestDatabase } from '@just-us/db/testing';
import { insertStatehouseRoster, STATEHOUSE_FIXTURE } from '@just-us/geo/testing';
import { type ConfigData, HtmlValidate } from 'html-validate';
import { JSDOM } from 'jsdom';
import { chromium } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditPage, formatAuditFailures } from '../scripts/audit-dist.js';
import { type BuiltSite, readBuiltSite } from '../scripts/built-site.js';
import { measurePageWeight } from '../scripts/check-page-weight.js';
import { ensureLoginRole, SUBSCRIBER_WRITER_LOGIN } from '../scripts/web-login-role.js';
import { PAGE_TYPES } from './server/page-types.js';
import { SUBSCRIBE_FINISHED_MESSAGE } from './server/subscribe/subscribe-log.js';
import {
  BUILD_TIMEOUT_MILLIS,
  buildFixtureSite,
  type PostedPage,
  PUBLIC_ORIGIN,
  parseLogLines,
  postBehindProxy,
  type RunningServer,
  startServer,
  WEB_PACKAGE_ROOT,
} from './testing/built-fixture-server.js';
import type { OutboxMail } from './testing/fixture-subscribe-services.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from './testing/web-login-role-for-tests.js';

const SCENARIO_TIMEOUT_MILLIS = 90_000;
const READER_ROLE = perProcessTestWebLoginRole(
  'justus_web_m4_01_route',
  'integration-only-password-m401r',
);
const WRITER_ROLE = perProcessTestWebLoginRole(
  'justus_sub_m4_01_route',
  'integration-only-password-m401w',
);
const FORM_SECRET = 'form-secret-of-this-test-0123456789';
const CANARY_EMAIL = 'canary-m4-01@example.invalid';
const SAME_ORIGIN = { origin: PUBLIC_ORIGIN } as const;
/** Nothing listens on port 1. */
const CLOSED_PORT = '1';

const linkIn = (mail: OutboxMail | undefined, path: string): string => {
  const url = mail?.textBody.split('\n').find((line) => line.startsWith(`${PUBLIC_ORIGIN}${path}`));
  if (url === undefined) {
    throw new Error(`the mail has no ${path} link`);
  }
  return new URL(url).pathname;
};
const headingOf = (page: PostedPage): string =>
  new JSDOM(page.html).window.document.querySelector('h1')?.textContent ?? '';

describe('the digest sign-up on the built server (M4-01)', () => {
  const testDatabase = useFreshTestDatabase();
  let webDatabaseUrl = '';
  let subscribeDatabaseUrl = '';
  let outDirectory = '';
  let outboxDirectory = '';
  let outbox = '';
  let site: BuiltSite;
  let validator: HtmlValidate;
  let visitor = 0;

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      testDatabase.connectionString,
      READER_ROLE,
    );
    const client = await testDatabase.pool.connect();
    try {
      await ensureLoginRole(client, WRITER_ROLE, SUBSCRIBER_WRITER_LOGIN);
    } finally {
      client.release();
    }
    const url = new URL(testDatabase.connectionString);
    url.username = WRITER_ROLE.roleName;
    url.password = WRITER_ROLE.password;
    subscribeDatabaseUrl = url.toString();
    await truncateAllTables(testDatabase.db);
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db);
    outDirectory = await buildFixtureSite(webDatabaseUrl, { isDigestSignupOpen: true });
    outboxDirectory = await mkdtemp(join(tmpdir(), 'just-us-outbox-'));
    site = await readBuiltSite(join(outDirectory, 'client'));
    const methodology = await readFile(join(outDirectory, 'client/methodology/index.html'), 'utf8');
    expect(methodology).toContain('What happens to your email address');
    expect(methodology).not.toContain('not available yet');
    const config = JSON.parse(
      await readFile(join(WEB_PACKAGE_ROOT, '.htmlvalidate.json'), 'utf8'),
    ) as ConfigData;
    validator = new HtmlValidate({ ...config, root: true });
  }, BUILD_TIMEOUT_MILLIS);

  afterAll(async () => {
    for (const directory of [outDirectory, outboxDirectory].filter((path) => path !== '')) {
      await rm(directory, { recursive: true, force: true });
    }
    await dropTestWebLoginRole(testDatabase.pool, READER_ROLE);
    await dropTestWebLoginRole(testDatabase.pool, WRITER_ROLE);
  });

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db);
    outbox = join(outboxDirectory, `${visitor}-${Date.now()}.ndjson`);
  });

  const start = (overrides: Readonly<Record<string, string>> = {}): Promise<RunningServer> =>
    startServer(outDirectory, 'normal', webDatabaseUrl, {
      POSTMARK_SERVER_TOKEN: 'synthetic-server-token',
      POSTMARK_WEBHOOK_USERNAME: 'postmark',
      POSTMARK_WEBHOOK_PASSWORD: 'webhook-password-of-this-test',
      SUBSCRIBE_DATABASE_URL: subscribeDatabaseUrl,
      SUBSCRIBE_FORM_SECRET: FORM_SECRET,
      SUBSCRIBE_FIXTURE_OUTBOX: outbox,
      ...overrides,
    });

  const mails = async (): Promise<readonly OutboxMail[]> =>
    (await readFile(outbox, 'utf8').catch(() => ''))
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as OutboxMail);
  const waitForMails = async (expected: number): Promise<readonly OutboxMail[]> => {
    await vi.waitFor(async () => expect(await mails()).toHaveLength(expected), { timeout: 5_000 });
    return mails();
  };

  /** One browser post from its own network, so the suite never meets the rate limit by accident. */
  const post = (
    server: RunningServer,
    path: string,
    fields: Readonly<Record<string, string>> = {},
    headers: Readonly<Record<string, string>> = SAME_ORIGIN,
  ): Promise<PostedPage> => {
    visitor += 1;
    return postBehindProxy(server, path, new URLSearchParams(fields).toString(), {
      'x-forwarded-for': `203.0.113.${visitor % 250}`,
      ...headers,
    });
  };

  /** The hidden field of a real result page. */
  const lookUpDistricts = async (server: RunningServer): Promise<string> => {
    const page = await post(server, '/lookup/results', { address: STATEHOUSE_FIXTURE.input });
    await expectWellFormedPage(page, 'results with the form', 200);
    const document = new JSDOM(page.html).window.document;
    expect(document.querySelector('form[action="/subscribe"]')).not.toBeNull();
    expect(page.html).not.toMatch(/<script|<astro-island/);
    return document.querySelector('input[name="districts"]')?.getAttribute('value') ?? '';
  };

  async function expectWellFormedPage(
    page: PostedPage,
    label: string,
    status: number,
  ): Promise<void> {
    expect(page.status, label).toBe(status);
    expect(page.headers.get('cache-control'), label).toBe('no-store');
    expect(page.headers.get('x-robots-tag'), label).toBe('noindex');
    expect(page.headers.get('set-cookie'), label).toBeNull();
    expect(page.headers.get('location'), label).toBeNull();
    const weight = measurePageWeight(site, label, page.html, 'lookup', PAGE_TYPES.lookup);
    expect(weight.documentBytes, label).toBeLessThanOrEqual(weight.documentBudgetBytes);
    const report = await validator.validateString(page.html, label);
    expect(
      report.results.flatMap((result) =>
        result.messages.map((message) => `${message.ruleId} ${message.message}`),
      ),
      label,
    ).toEqual([]);
    const failures = auditPage(site, label, page.html, PAGE_TYPES.lookup);
    expect(failures, formatAuditFailures(failures)).toEqual([]);
  }

  const subscribeLines = (server: RunningServer) =>
    parseLogLines(server.output()).filter((line) => line['msg'] === SUBSCRIBE_FINISHED_MESSAGE);

  it(
    'a resident signs up, confirms and stops; only the address, the districts and dates are kept',
    async () => {
      const server = await start();
      try {
        const districts = await lookUpDistricts(server);
        const accepted = await post(server, '/subscribe', { email: CANARY_EMAIL, districts });
        await expectWellFormedPage(accepted, 'accepted', 200);
        expect(headingOf(accepted)).toBe('Check your email');
        expect(accepted.html).not.toContain(CANARY_EMAIL);
        const [mail] = await waitForMails(1);
        expect(mail?.to).toBe(CANARY_EMAIL);
        const confirmPath = linkIn(mail, '/subscribe/confirm/');
        const stopPath = linkIn(mail, '/unsubscribe/');
        expect(mail?.oneClickUnsubscribeUrl).toBe(`${PUBLIC_ORIGIN}${stopPath}`);

        // Opening either link, as a mail scanner does, changes nothing.
        for (const path of [confirmPath, stopPath]) {
          const opened = await fetch(`${server.origin}${path}`);
          expect(opened.status).toBe(200);
          expect(opened.headers.get('cache-control')).toBe('no-store');
          expect(await opened.text()).not.toContain(path);
        }
        expect(await testDatabase.db.select().from(subscribers)).toMatchObject([
          { status: 'pending' },
        ]);

        const confirmed = await post(server, confirmPath);
        await expectWellFormedPage(confirmed, 'confirmed', 200);
        expect((await post(server, confirmPath)).html).toBe(confirmed.html);
        expect(await testDatabase.db.select().from(subscribers)).toMatchObject([
          { status: 'active' },
        ]);
        expect(await testDatabase.db.select().from(subscriberDistricts)).toHaveLength(4);

        const stopped = await post(server, stopPath);
        await expectWellFormedPage(stopped, 'stopped', 200);
        expect((await post(server, stopPath)).html).toBe(stopped.html);
        expect(await testDatabase.db.select().from(subscribers)).toMatchObject([
          { status: 'unsubscribed' },
        ]);

        // Every form problem, with a canary in each field.
        const problems: readonly (readonly [string, Readonly<Record<string, string>>, number])[] = [
          ['no email', { email: '', districts }, 422],
          ['a bad email', { email: 'canary-not-an-email', districts }, 422],
          ['a changed field', { email: CANARY_EMAIL, districts: `${districts}canary` }, 400],
          ['a link that is not ours', {}, 410],
        ];
        for (const [label, fields, status] of problems) {
          const path = status === 410 ? '/subscribe/confirm/canary-token' : '/subscribe';
          const page = await post(server, path, fields);
          await expectWellFormedPage(page, label, status);
          expect(page.html, label).not.toContain('canary');
        }
        await expectWellFormedPage(await post(server, '/unsubscribe/canary-token'), 'unknown', 404);

        const redirected = await fetch(`${server.origin}/subscribe`, { redirect: 'manual' });
        expect([redirected.status, redirected.headers.get('location')]).toEqual([303, '/lookup']);

        await server.stop();
        const output = server.output();
        for (const canary of [
          CANARY_EMAIL,
          'canary',
          confirmPath.split('/').at(-1) ?? '',
          stopPath.split('/').at(-1) ?? '',
          districts,
          STATEHOUSE_FIXTURE.input,
          '203.0.113.',
        ]) {
          expect(output).not.toContain(canary);
        }
        expect(output).not.toMatch(/Could not render|Unhandled rejection/);
        expect(subscribeLines(server).map((line) => [line['action'], line['outcome']])).toEqual(
          expect.arrayContaining([
            ['subscribe', 'accepted'],
            ['confirm-email', 'sent'],
            ['confirm', 'confirmed'],
            ['confirm', 'already-confirmed'],
            ['unsubscribe', 'unsubscribed'],
            ['unsubscribe', 'already-stopped'],
            ['unsubscribe', 'not-found'],
          ]),
        );
        const rows = JSON.stringify([
          await testDatabase.db.select().from(subscribers),
          await testDatabase.db.select().from(subscriberDistricts),
          await testDatabase.db.select().from(magicLinkTokens),
        ]);
        expect(rows).toContain(CANARY_EMAIL);
        expect(rows).not.toContain(confirmPath.split('/').at(-1) ?? '');
        expect(rows).not.toMatch(/washington|46204|203\.0\.113|-86\.1|39\.7/i);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'answers the same bytes whatever it knows about an address',
    async () => {
      const server = await start();
      try {
        const districts = await lookUpDistricts(server);
        await testDatabase.db.insert(subscribers).values([
          { email: 'active@example.invalid', unsubscribeToken: 'a', status: 'active' },
          { email: 'complained@example.invalid', unsubscribeToken: 'c', status: 'complained' },
          { email: 'bounced@example.invalid', unsubscribeToken: 'b', status: 'bounced' },
        ]);
        const answers: PostedPage[] = [];
        for (const name of ['new', 'active', 'complained', 'bounced', 'new', 'new', 'new']) {
          answers.push(
            await post(server, '/subscribe', { email: `${name}@example.invalid`, districts }),
          );
        }
        const fingerprints = answers.map(({ status, headers, html }) =>
          JSON.stringify([
            status,
            [...headers].filter(([name]) => !['date', 'keep-alive'].includes(name)),
            html,
          ]),
        );
        expect(new Set(fingerprints).size).toBe(1);
        // Three for the new address (the fourth is over its cap), one active, one bounced.
        const recipients = (await waitForMails(5)).map(({ to }) => to);
        expect(recipients).not.toContain('complained@example.invalid');
        expect(recipients.filter((to) => to === 'new@example.invalid')).toHaveLength(3);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'takes the one-click POST of a mail program (RFC 8058): no Origin, either encoding, no redirect',
    async () => {
      const server = await start();
      try {
        const token = 'u'.repeat(43);
        const path = `/unsubscribe/${token}`;
        await testDatabase.db.insert(subscribers).values({
          email: CANARY_EMAIL,
          unsubscribeToken: token,
          status: 'active',
          confirmedAt: new Date('2026-12-01T00:00:00Z'),
        });
        const urlencoded = await post(server, path, { 'List-Unsubscribe': 'One-Click' }, {});
        await expectWellFormedPage(urlencoded, 'one-click, urlencoded', 200);
        expect(await testDatabase.db.select().from(subscribers)).toMatchObject([
          { status: 'unsubscribed' },
        ]);
        await testDatabase.db.update(subscribers).set({ status: 'active' });
        const boundary = 'one-click-boundary';
        const multipart = await postBehindProxy(
          server,
          path,
          `--${boundary}\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--${boundary}--\r\n`,
          { 'content-type': `multipart/form-data; boundary=${boundary}` },
        );
        await expectWellFormedPage(multipart, 'one-click, multipart', 200);
        expect(await testDatabase.db.select().from(subscribers)).toMatchObject([
          { status: 'unsubscribed' },
        ]);
        // A page of another site cannot press the button.
        for (const origin of ['null', 'https://other.example.org']) {
          expect((await post(server, path, {}, { origin })).status, origin).toBe(403);
        }
        expect(server.output()).not.toContain(token);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'a database that is away is a 503 page, a database error a 500 page, and neither is quoted',
    async () => {
      const awayUrl = new URL(subscribeDatabaseUrl);
      awayUrl.port = CLOSED_PORT;
      const away = await start({ SUBSCRIBE_DATABASE_URL: awayUrl.toString() });
      let districts = '';
      try {
        districts = await lookUpDistricts(away);
        const page = await post(away, '/subscribe', { email: CANARY_EMAIL, districts });
        await expectWellFormedPage(page, 'database away', 503);
        const stop = await post(away, `/unsubscribe/${'u'.repeat(43)}`);
        await expectWellFormedPage(stop, 'unsubscribe, database away', 503);
        expect(away.output()).not.toContain(CANARY_EMAIL);
        expect(subscribeLines(away)).toMatchObject([
          { outcome: 'unavailable', errorCode: 'WEB_SUBSCRIBER_DATABASE_UNAVAILABLE' },
          { outcome: 'unavailable' },
        ]);
      } finally {
        await away.stop();
      }
      // The second token of one subscriber now breaks a unique index, whose detail quotes the key.
      await testDatabase.pool.query(
        'create unique index one_token_only on magic_link_tokens (subscriber_id)',
      );
      const server = await start();
      try {
        await post(server, '/subscribe', { email: CANARY_EMAIL, districts });
        const page = await post(server, '/subscribe', { email: CANARY_EMAIL, districts });
        await expectWellFormedPage(page, 'unique violation', 500);
        await server.stop();
        const output = server.output();
        expect(output).toContain('"errorCode":"MAIL_SUBSCRIBER_STORE"');
        const [row] = await testDatabase.db.select().from(subscribers);
        for (const canary of [CANARY_EMAIL, row?.id ?? '', row?.unsubscribeToken ?? '', 'Key (']) {
          expect(output).not.toContain(canary);
        }
      } finally {
        await server.stop();
        await testDatabase.pool.query('drop index one_token_only');
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'works in a browser without JavaScript: large targets, reflow, a focused error summary',
    async () => {
      const server = await start();
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({
          javaScriptEnabled: false,
          viewport: { width: 320, height: 800 },
        });
        const page = await context.newPage();
        // The browser asks the public origin; this stands in for Caddy, assets included.
        await page.route(`${PUBLIC_ORIGIN}/**`, async (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          if (path.startsWith('/_astro/')) {
            await route.fulfill({ path: join(outDirectory, 'client', path) });
            return;
          }
          if (request.method() === 'POST') {
            const posted = await postBehindProxy(server, path, request.postData() ?? '', {
              origin: PUBLIC_ORIGIN,
              'x-forwarded-for': '198.51.100.9',
            });
            await route.fulfill({
              status: posted.status,
              contentType: 'text/html; charset=utf-8',
              body: posted.html,
            });
            return;
          }
          const got = await fetch(`${server.origin}${path}`);
          await route.fulfill({
            status: got.status,
            contentType: 'text/html; charset=utf-8',
            body: await got.text(),
          });
        });
        const districts = await lookUpDistricts(server);
        const found = await post(server, '/lookup/results', {
          address: STATEHOUSE_FIXTURE.input,
        });
        await page.route(`${PUBLIC_ORIGIN}/results-under-test`, (route) =>
          route.fulfill({ contentType: 'text/html; charset=utf-8', body: found.html }),
        );
        const expectUsable = async (label: string): Promise<void> => {
          expect(
            await page.evaluate('document.documentElement.scrollWidth'),
            label,
          ).toBeLessThanOrEqual(320);
          for (const control of await page
            .locator('input[type="email"], button[type="submit"]')
            .all()) {
            expect((await control.boundingBox())?.height, label).toBeGreaterThanOrEqual(44);
          }
        };

        await page.goto(`${PUBLIC_ORIGIN}/results-under-test`);
        await expectUsable('results');
        expect(await page.getByLabel('Email address').inputValue()).toBe('');
        // Passes the browser's own check and fails ours.
        await page.getByLabel('Email address').fill('resident@nowhere');
        await page.getByRole('button', { name: 'Send me the link' }).click();
        await page.waitForURL(`${PUBLIC_ORIGIN}/subscribe`);
        await expectUsable('problem');
        expect(await page.evaluate('document.activeElement.id')).toBe('digest-error-summary');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Enter');
        expect(await page.evaluate('document.activeElement.id')).toBe('digest-email');
        expect(await page.locator('input[name="districts"]').getAttribute('value')).toBe(districts);

        await page.getByLabel('Email address').fill('resident@example.invalid');
        await page.keyboard.press('Enter');
        await page.getByRole('heading', { name: 'Check your email' }).waitFor();
        const [mail] = await waitForMails(1);
        await page.goto(`${PUBLIC_ORIGIN}${linkIn(mail, '/subscribe/confirm/')}`);
        await expectUsable('confirm');
        await page.getByRole('button', { name: 'Start the digest' }).click();
        await page.getByRole('heading', { name: 'You will get the email digest' }).waitFor();
        await page.goto(`${PUBLIC_ORIGIN}${linkIn(mail, '/unsubscribe/')}`);
        await expectUsable('unsubscribe');
        await page.getByRole('button', { name: 'Stop the digest' }).click();
        await page.getByRole('heading', { name: 'You will get no more digests from us' }).waitFor();
        expect(await testDatabase.db.select().from(subscribers)).toMatchObject([
          { status: 'unsubscribed' },
        ]);

        await server.stop();
        for (const canary of ['resident@', '198.51.100', STATEHOUSE_FIXTURE.input]) {
          expect(server.output()).not.toContain(canary);
        }
        for (const line of subscribeLines(server)) {
          expect(JSON.stringify(line)).not.toMatch(/@|[A-Za-z0-9_-]{43}|Nonexistent/);
        }
      } finally {
        await browser.close();
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'with mail off the lookup answers without the form, and sign-up says so',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        const page = await post(server, '/lookup/results', { address: STATEHOUSE_FIXTURE.input });
        expect(page.status).toBe(200);
        expect(page.html).not.toContain('action="/subscribe"');
        const signUp = await post(server, '/subscribe', { email: CANARY_EMAIL, districts: 'x' });
        await expectWellFormedPage(signUp, 'mail off', 503);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );
});
