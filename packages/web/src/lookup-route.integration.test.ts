/**
 * The lookup route as deployed: `astro build --config astro.lookup-fixture.config.ts` (recorded
 * Census answers, test database through a read-only login role), then the real built server
 * (`node scripts/serve-web.ts dist`, which hands requests to the adapter) as a child process per scenario, driven over real HTTP with the form
 * a browser without JavaScript sends. The child's entire stdout and stderr are captured and scanned
 * with the geo privacy helpers (design §8.1, AC 1). Every page is measured against the lookup budget
 * with the fixture build's own hashed assets, validated, and audited (AC 3, AC 5).
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { seedAll, subscribers } from '@just-us/db';
import { truncateAllTables, useFreshTestDatabase } from '@just-us/db/testing';
import {
  ALLEN_COUNTY_COURTHOUSE_FIXTURE,
  BROWN_COUNTY_COURTHOUSE_FIXTURE,
  findForbiddenFragments,
  findLocationLogKeys,
  insertStatehouseRoster,
  LOCATION_REQUEST_FRAGMENTS,
  loadCascadeRecordings,
  NO_MATCH_FIXTURE,
  pointLeakFragments,
  RESOLVED_GEOCODER_FIXTURES,
  STATEHOUSE_ADDRESS_FRAGMENTS,
  STATEHOUSE_FIXTURE,
  WEST_OHIO_STREET_FIXTURE,
} from '@just-us/geo/testing';
import { readPostmarkFixture } from '@just-us/mail/testing';
import { type ConfigData, HtmlValidate } from 'html-validate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditPage, formatAuditFailures } from '../scripts/audit-dist.js';
import { type BuiltSite, readBuiltSite } from '../scripts/built-site.js';
import { measurePageWeight, type PageWeight } from '../scripts/check-page-weight.js';
import { ensureLoginRole, SUBSCRIBER_WRITER_LOGIN } from '../scripts/web-login-role.js';
import { LOOKUP_REQUEST_FINISHED_MESSAGE } from './server/lookup/lookup-log.js';
import { BYTES_PER_KIBIBYTE, PAGE_TYPES } from './server/page-types.js';
import type { LookupFixtureScenario } from './testing/fixture-lookup-services.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from './testing/web-login-role-for-tests.js';

const execFileAsync = promisify(execFile);
/** The server entry: Node builtins only, run without tsx (the adapter is in middleware mode). */
const SERVE_WEB = fileURLToPath(new URL('../scripts/serve-web.ts', import.meta.url));
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
/** Inside the package (git-ignored), so the server chunks resolve third-party packages (M2-04). */
const INTEGRATION_BUILDS_DIRECTORY = join(WEB_PACKAGE_ROOT, '.integration-builds');
const BUILD_TIMEOUT_MILLIS = 180_000;
const SERVER_START_TIMEOUT_MILLIS = 20_000;
const SCENARIO_TIMEOUT_MILLIS = 60_000;
const LOOPBACK = '127.0.0.1';
/** Built in as SITE_ORIGIN, so `security.allowedDomains` names it as on the deployed site (M2-30). */
const SITE_HOSTNAME = 'lookup.example.org';
const PUBLIC_ORIGIN = `https://${SITE_HOSTNAME}`;
/** A documentation address (RFC 5737), as Caddy would report the visitor. */
const VISITOR_ADDRESS = '203.0.113.30';
/** In the Referer's query of every proxied post: logging the Referer would print it (M2-30). */
const REFERER_MARKER = 'referer-marker-m2-30';
const LISTENING_LINE = /Server listening on/;

/** Per process: roles are cluster-wide, so another worktree's run never drops this one. */
const ROUTE_TEST_ROLE = perProcessTestWebLoginRole(
  'justus_web_m2_09_route',
  'integration-only-password-4be7',
);

/** The subscriber-writer login of the webhook test, and the password it sends (M4-02). */
const WEBHOOK_TEST_ROLE = perProcessTestWebLoginRole(
  'justus_sub_m4_02_route',
  'integration-only-password-m402',
);
const WEBHOOK_PASSWORD = 'webhook-password-of-this-test';

/** One character over the Census's 100, as the form would send it. */
const ONE_HUNDRED_ONE_CHARACTERS = `${'9'.repeat(4)} Long Street ${'x'.repeat(84)}`;

interface RunningServer {
  readonly origin: string;
  /** Everything the child printed, both streams, in order received. */
  readonly output: () => string;
  readonly stop: () => Promise<void>;
}

interface PostedPage {
  readonly status: number;
  readonly headers: Headers;
  readonly html: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, LOOPBACK, () => {
      const address = probe.address();
      probe.close(() => {
        if (address === null || typeof address === 'string') {
          reject(new Error('no port'));
          return;
        }
        resolve(address.port);
      });
    });
  });
}

async function startServer(
  outDirectory: string,
  scenario: LookupFixtureScenario,
  webDatabaseUrl: string,
  extraEnvironment: Readonly<Record<string, string>> = {},
): Promise<RunningServer> {
  const port = await freePort();
  const chunks: string[] = [];
  const child: ChildProcess = spawn(process.execPath, [SERVE_WEB, outDirectory], {
    cwd: WEB_PACKAGE_ROOT,
    // Only what the server needs: no owner DATABASE_URL, no TEST_DATABASE_URL.
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      HOST: LOOPBACK,
      PORT: String(port),
      WEB_DATABASE_URL: webDatabaseUrl,
      LOOKUP_FIXTURE_SCENARIO: scenario,
      ...extraEnvironment,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`the ${scenario} server did not start:\n${chunks.join('')}`)),
      SERVER_START_TIMEOUT_MILLIS,
    );
    const onData = (data: Buffer): void => {
      chunks.push(data.toString('utf8'));
      if (LISTENING_LINE.test(chunks.join(''))) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`the ${scenario} server exited with ${code}:\n${chunks.join('')}`));
    });
  });
  return {
    origin: `http://${LOOPBACK}:${port}`,
    output: () => chunks.join(''),
    stop: async () => {
      child.kill('SIGTERM');
      await exited;
    },
  };
}

async function postForm(
  server: RunningServer,
  body: string,
  options: { readonly path?: string; readonly contentType?: string } = {},
): Promise<PostedPage> {
  const response = await fetch(`${server.origin}${options.path ?? '/lookup/results'}`, {
    method: 'POST',
    headers: { 'content-type': options.contentType ?? 'application/x-www-form-urlencoded' },
    body,
    redirect: 'manual',
  });
  return { status: response.status, headers: response.headers, html: await response.text() };
}

/**
 * A form POST as it reaches Node behind Caddy: the public Host and the X-Forwarded-* headers Caddy
 * sets. node:http, not fetch, so Host is ours and no Sec-Fetch-* header is added: exactly what a
 * browser without Fetch Metadata (Safari before 16.4) sends.
 */
function postFormBehindProxy(
  server: RunningServer,
  body: string,
  browserHeaders: Readonly<Record<string, string>>,
): Promise<PostedPage> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      `${server.origin}/lookup/results`,
      {
        method: 'POST',
        headers: {
          host: SITE_HOSTNAME,
          'x-forwarded-host': SITE_HOSTNAME,
          'x-forwarded-proto': 'https',
          'x-forwarded-for': VISITOR_ADDRESS,
          referer: `${PUBLIC_ORIGIN}/lookup?marker=${REFERER_MARKER}`,
          'content-type': 'application/x-www-form-urlencoded',
          ...browserHeaders,
        },
      },
      (response) => {
        const parts: Buffer[] = [];
        response.on('data', (part: Buffer) => parts.push(part));
        response.on('error', reject);
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: new Headers(
              Object.entries(response.headersDistinct).flatMap(([name, values]) =>
                (values ?? []).map((value): [string, string] => [name, value]),
              ),
            ),
            html: Buffer.concat(parts).toString('utf8'),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

/** Whether a page's own markup would change the Referrer-Policy header it is served with (M2-30). */
const overridesReferrerPolicy = (html: string): boolean =>
  /<meta[^>]*name=["']?referrer|referrerpolicy=|<form[^>]*noreferrer/i.test(html);

const formBody = (address: string): string => new URLSearchParams({ address }).toString();

/** pino lines parsed, minus their wall-clock `time` (an ISO time can match a coordinate digit run). */
function parseLogLines(output: string): readonly Readonly<Record<string, unknown>>[] {
  return output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('a log line is not a JSON object');
      }
      const { time: _time, ...rest } = Object.fromEntries(Object.entries(parsed));
      return rest;
    });
}

/** The output with pino's `time` and Astro's leading clock removed, for fragment scans. */
function scannableOutput(output: string): string {
  return output
    .split('\n')
    .map((line) => line.replace(/"time":"[^"]*"/, '').replace(/^\d{2}:\d{2}:\d{2} /, ''))
    .join('\n');
}

const requestLines = (output: string) =>
  parseLogLines(output).filter((record) => record['msg'] === LOOKUP_REQUEST_FINISHED_MESSAGE);

describe('the lookup route on the built server (M2-09)', () => {
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  let webDatabaseUrl = '';
  let outDirectory = '';
  let site: BuiltSite;
  let validator: HtmlValidate;
  const weights: PageWeight<'lookup'>[] = [];

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      testDatabase.connectionString,
      ROUTE_TEST_ROLE,
    );
    // The roster is in the database the build reads, so the build emits the legislator pages the
    // lookup links to (links turn on once the legislator page type exists, M2-06); beforeEach
    // truncates and re-inserts the same rows for each test. beforeAll runs before that first
    // truncation, so it starts from empty tables itself.
    await truncateAllTables(testDatabase.db);
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db);
    await mkdir(INTEGRATION_BUILDS_DIRECTORY, { recursive: true });
    outDirectory = await mkdtemp(join(INTEGRATION_BUILDS_DIRECTORY, 'lookup-'));
    await execFileAsync(
      process.execPath,
      [ASTRO_CLI, 'build', '--config', 'astro.lookup-fixture.config.ts', '--outDir', outDirectory],
      {
        cwd: WEB_PACKAGE_ROOT,
        timeout: BUILD_TIMEOUT_MILLIS,
        env: {
          PATH: process.env['PATH'] ?? '',
          HOME: process.env['HOME'] ?? '',
          ASTRO_TELEMETRY_DISABLED: '1',
          WEB_DATABASE_URL: webDatabaseUrl,
          SITE_ORIGIN: PUBLIC_ORIGIN,
        },
      },
    );
    site = await readBuiltSite(join(outDirectory, 'client'));
    const config = JSON.parse(
      await readFile(join(WEB_PACKAGE_ROOT, '.htmlvalidate.json'), 'utf8'),
    ) as ConfigData;
    validator = new HtmlValidate({ ...config, root: true });
  }, BUILD_TIMEOUT_MILLIS);

  afterAll(async () => {
    // The measured on-demand weights, for the card (gzip level 9, with the fixture build's assets).
    for (const weight of weights) {
      console.error(
        `lookup on-demand page ${weight.relativePath}: ${(weight.documentBytes / BYTES_PER_KIBIBYTE).toFixed(1)}/${(weight.documentBudgetBytes / BYTES_PER_KIBIBYTE).toFixed(1)} KiB, fonts ${(weight.fontBytes / BYTES_PER_KIBIBYTE).toFixed(1)} KiB`,
      );
    }
    if (outDirectory !== '') {
      await rm(outDirectory, { recursive: true, force: true });
    }
    await dropTestWebLoginRole(testDatabase.pool, ROUTE_TEST_ROLE);
  });

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db);
  });

  // Here, and not in a suite of its own, because this is the only real build with a running server (M4-02).
  it(
    'the Postmark webhook on the built server: 401, 413, 200 and 404, and no address in the output',
    async () => {
      const bounce = JSON.stringify(readPostmarkFixture('documentation/webhook-bounce'));
      const post = async (
        server: RunningServer,
        body: string,
        password: string | null,
      ): Promise<number> => {
        const response = await fetch(`${server.origin}/hooks/postmark`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(password === null
              ? {}
              : { authorization: `Basic ${btoa(`postmark:${password}`)}` }),
          },
          body,
        });
        expect(await response.text()).toBe('');
        return response.status;
      };
      const client = await testDatabase.pool.connect();
      try {
        await ensureLoginRole(client, WEBHOOK_TEST_ROLE, SUBSCRIBER_WRITER_LOGIN);
      } finally {
        client.release();
      }
      const subscribeUrl = new URL(testDatabase.connectionString);
      subscribeUrl.username = WEBHOOK_TEST_ROLE.roleName;
      subscribeUrl.password = WEBHOOK_TEST_ROLE.password;
      await testDatabase.db.insert(subscribers).values({
        email: 'resident@example.invalid',
        unsubscribeToken: 'webhook-test-token',
        status: 'active',
        confirmedAt: new Date('2026-01-01T00:00:00Z'),
      });
      const configured = await startServer(outDirectory, 'normal', webDatabaseUrl, {
        POSTMARK_SERVER_TOKEN: 'synthetic-server-token',
        POSTMARK_WEBHOOK_USERNAME: 'postmark',
        POSTMARK_WEBHOOK_PASSWORD: WEBHOOK_PASSWORD,
        SUBSCRIBE_DATABASE_URL: subscribeUrl.toString(),
        SUBSCRIBE_FORM_SECRET: 'f'.repeat(32),
      });
      try {
        expect(await post(configured, bounce, null)).toBe(401);
        expect(await post(configured, bounce, 'wrong')).toBe(401);
        expect(await post(configured, 'x'.repeat(17 * BYTES_PER_KIBIBYTE), WEBHOOK_PASSWORD)).toBe(
          413,
        );
        expect(await post(configured, bounce, WEBHOOK_PASSWORD)).toBe(200);
        expect(configured.output()).toContain('"outcome":"applied"');
        expect(configured.output()).not.toContain('resident@example.invalid');
        expect(configured.output()).not.toContain(WEBHOOK_PASSWORD);
      } finally {
        await configured.stop();
        await dropTestWebLoginRole(testDatabase.pool, WEBHOOK_TEST_ROLE);
      }
      expect(
        await testDatabase.db.select({ status: subscribers.status }).from(subscribers),
      ).toEqual([{ status: 'bounced' }]);
      await testDatabase.db.delete(subscribers);
      const unconfigured = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        expect(await post(unconfigured, bounce, WEBHOOK_PASSWORD)).toBe(404);
      } finally {
        await unconfigured.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  /** Weight within the lookup budget, valid HTML, and the audit's page checks. */
  async function expectWellFormedPage(page: PostedPage, label: string): Promise<void> {
    expect(page.headers.get('cache-control'), label).toBe('no-store');
    expect(page.headers.get('x-robots-tag'), label).toBe('noindex');
    // M2-03 T9: the methodology page says the site uses no cookies.
    expect(page.headers.get('set-cookie'), label).toBeNull();
    // M2-03 T13: the on-demand pages carry the footer link too.
    expect(page.html, label).toContain('<a href="/methodology">Read how this site works</a>');
    // Only the 303s carry a Location, and only the bare form path (asserted where they are sent).
    expect(page.headers.get('location'), label).toBeNull();
    expect(page.html, label).toMatch(/^<!DOCTYPE html>/);
    // M2-29: an on-demand page that shows an address carries icons but no link-preview tags.
    expect(page.html, label).not.toMatch(/og:|twitter:|rel="canonical"/);
    expect(page.html, label).toContain('<link rel="manifest"');
    const weight = measurePageWeight(site, label, page.html, 'lookup', PAGE_TYPES.lookup);
    weights.push(weight);
    expect(weight.documentBytes, label).toBeLessThanOrEqual(weight.documentBudgetBytes);
    expect(weight.fontBytes, label).toBeLessThanOrEqual(weight.fontBudgetBytes);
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

  /** The AC 1 scan over everything the child printed. */
  function expectNothingLeaked(output: string, extraFragments: readonly string[] = []): void {
    const forbidden = [
      ...RESOLVED_GEOCODER_FIXTURES.flatMap((fixture) => [
        fixture.input,
        fixture.expected.matchedAddress,
      ]),
      NO_MATCH_FIXTURE.input,
      ONE_HUNDRED_ONE_CHARACTERS,
      ...STATEHOUSE_ADDRESS_FRAGMENTS,
      ...LOCATION_REQUEST_FRAGMENTS,
      'calhoun',
      'nonexistent',
      ...extraFragments,
    ];
    expect(findForbiddenFragments(scannableOutput(output), forbidden)).toEqual([]);
    expect(findLocationLogKeys(parseLogLines(output))).toEqual([]);
    // Nothing escaped the handler: the adapter prints the request URL only for an uncaught error.
    expect(output).not.toMatch(/Could not render|Unhandled rejection/);
  }

  it(
    'normal: every fixture input gets a complete page; the 11th lookup is 429; nothing leaks',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        const expectations: (readonly [string, string, number, string])[] = [
          [STATEHOUSE_FIXTURE.label, STATEHOUSE_FIXTURE.input, 200, 'resolved'],
          [WEST_OHIO_STREET_FIXTURE.label, WEST_OHIO_STREET_FIXTURE.input, 200, 'resolved'],
          [
            ALLEN_COUNTY_COURTHOUSE_FIXTURE.label,
            ALLEN_COUNTY_COURTHOUSE_FIXTURE.input,
            200,
            'resolved',
          ],
          [
            BROWN_COUNTY_COURTHOUSE_FIXTURE.label,
            BROWN_COUNTY_COURTHOUSE_FIXTURE.input,
            200,
            'resolved',
          ],
          [NO_MATCH_FIXTURE.label, NO_MATCH_FIXTURE.input, 200, 'no-match'],
          ['empty', '   ', 422, 'invalid-address'],
          ['101 characters', ONE_HUNDRED_ONE_CHARACTERS, 422, 'invalid-address'],
        ];
        const pages = new Map<string, PostedPage>();
        for (const [label, input, status] of expectations) {
          const page = await postForm(server, formBody(input));
          expect(page.status, label).toBe(status);
          await expectWellFormedPage(page, label);
          pages.set(label, page);
        }

        const statehouse = pages.get(STATEHOUSE_FIXTURE.label)?.html ?? '';
        expect(statehouse.split(STATEHOUSE_FIXTURE.expected.matchedAddress)).toHaveLength(2);
        expect(statehouse).toContain('Test Representative CD-07');
        expect(statehouse).toContain('Test State Representative HD-97');
        expect(statehouse).not.toContain('<script');
        expect(statehouse).not.toContain('<astro-island');
        // Allen County has no roster in the test database: every seat shows the vacancy line.
        expect(pages.get(ALLEN_COUNTY_COURTHOUSE_FIXTURE.label)?.html).toContain(
          'We have no one on record for this seat today.',
        );
        const noMatch = pages.get(NO_MATCH_FIXTURE.label)?.html ?? '';
        expect(noMatch).toContain(
          'found no match for that address in its current or 2020 Census address lists.',
        );
        expect(noMatch).toMatch(/<ol[^>]*>\s*<li>Re-enter it with the city, state, and ZIP code/);
        expect(noMatch).toMatch(/<form method="post" action="\/lookup\/results"/);
        expect(pages.get('empty')?.html).toContain(
          '<title>Error: Check your address | just us</title>',
        );

        // Five lookups so far reached the Census; five more are allowed, the eleventh is refused.
        for (let lookup = 6; lookup <= 10; lookup += 1) {
          expect(
            (await postForm(server, formBody(NO_MATCH_FIXTURE.input))).status,
            `lookup ${lookup}`,
          ).toBe(200);
        }
        const limited = await postForm(server, formBody(NO_MATCH_FIXTURE.input));
        expect(limited.status).toBe(429);
        // Up to 60 s: the server's real clock refills while the first ten lookups run (the exact 60 is
        // proven under fake time in client-rate-limiter.test.ts and handle-lookup-request.test.ts).
        const retryAfter = Number(limited.headers.get('retry-after'));
        expect(
          Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60,
          String(retryAfter),
        ).toBe(true);
        expect(limited.html).toContain('You have looked up many addresses in a short time.');
        await expectWellFormedPage(limited, '429');

        // A query string, GET and HEAD go back to the form with a bare Location.
        const statehouseQuery = `?address=${encodeURIComponent(STATEHOUSE_FIXTURE.input)}`;
        const queried = await postForm(server, formBody(STATEHOUSE_FIXTURE.input), {
          path: `/lookup/results${statehouseQuery}`,
        });
        expect([queried.status, queried.headers.get('location')]).toEqual([303, '/lookup']);
        expect(queried.headers.get('set-cookie')).toBeNull();
        for (const method of ['GET', 'HEAD']) {
          const response = await fetch(`${server.origin}/lookup/results`, {
            method,
            redirect: 'manual',
          });
          expect([response.status, response.headers.get('location')], method).toEqual([
            303,
            '/lookup',
          ]);
          expect(response.headers.get('set-cookie'), method).toBeNull();
        }
        const unsupported = await postForm(
          server,
          JSON.stringify({ address: STATEHOUSE_FIXTURE.input }),
          {
            contentType: 'application/json',
          },
        );
        expect(unsupported.status).toBe(415);
        await expectWellFormedPage(unsupported, '415');
        const oversized = await postForm(
          server,
          formBody(`${STATEHOUSE_FIXTURE.input}${' '.repeat(20_000)}`),
        );
        expect(oversized.status).toBe(413);
        await expectWellFormedPage(oversized, '413');

        await server.stop();
        const output = server.output();
        expectNothingLeaked(output, [
          statehouseQuery,
          encodeURIComponent(STATEHOUSE_FIXTURE.input),
        ]);
        expect(requestLines(output).map((record) => record['outcome'])).toEqual([
          'resolved',
          'resolved',
          'resolved',
          'resolved',
          'no-match',
          'invalid-address',
          'invalid-address',
          'no-match',
          'no-match',
          'no-match',
          'no-match',
          'no-match',
          'rate-limited',
          'query-rejected',
          'method-redirect',
          'method-redirect',
          'unsupported-content-type',
          'body-too-large',
        ]);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'origin check: without Sec-Fetch-Site the full Origin gets the result page and Origin null gets 403 (M2-30)',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        const post = (browserHeaders: Readonly<Record<string, string>>): Promise<PostedPage> =>
          postFormBehindProxy(server, formBody(STATEHOUSE_FIXTURE.input), browserHeaders);

        // Safari before 16.4 on a page served with `Referrer-Policy: same-origin` (deploy/caddy/Caddyfile).
        const fullOrigin = await post({ origin: PUBLIC_ORIGIN });
        expect(fullOrigin.status).toBe(200);
        expect(fullOrigin.html).toContain('Test Representative CD-07');
        await expectWellFormedPage(fullOrigin, 'full Origin, no Sec-Fetch-Site');
        // Astro restricts scripts on this page with a header of its own, which Caddy must add to, not
        // replace (deploy/caddy/Caddyfile; both values are asserted in caddyfile.container.test.ts).
        expect(fullOrigin.headers.get('content-security-policy')).toMatch(/script-src /);
        expect(overridesReferrerPolicy(fullOrigin.html)).toBe(false);

        // A miss page carries the form again, so its policy decides the next post's Origin.
        const miss = await postFormBehindProxy(server, formBody(NO_MATCH_FIXTURE.input), {
          origin: PUBLIC_ORIGIN,
        });
        expect(miss.status).toBe(200);
        expect(miss.html).toMatch(/<form method="post" action="\/lookup\/results"/);
        expect(overridesReferrerPolicy(miss.html)).toBe(false);

        // The same browser under the old `no-referrer`: Astro's bare 403, before our code. Under
        // `same-origin` a browser never sends null for a same-origin post (Fetch standard, "append a
        // request Origin header"), so this answer is now left to posts from elsewhere.
        const nullOrigin = await post({ origin: 'null' });
        expect(nullOrigin.status).toBe(403);
        expect(nullOrigin.html).toBe('Cross-site POST form submissions are forbidden');

        // Why newer browsers never showed the defect: Sec-Fetch-Site is read first.
        const nullOriginWithMetadata = await post({
          origin: 'null',
          'sec-fetch-site': 'same-origin',
        });
        expect(nullOriginWithMetadata.status).toBe(200);

        // The protection itself still holds.
        expect((await post({ origin: 'https://other.example.org' })).status).toBe(403);

        await server.stop();
        expectNothingLeaked(server.output(), [VISITOR_ADDRESS, REFERER_MARKER]);
        // The two refused posts never reached the handler.
        expect(requestLines(server.output()).map((record) => record['outcome'])).toEqual([
          'resolved',
          'no-match',
          'resolved',
        ]);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it('no built page overrides the Referrer-Policy header with its own policy (M2-30)', () => {
    const pages = [...site.files].filter(([path]) => path.endsWith('.html'));
    expect(pages.length).toBeGreaterThan(0);
    const overriding = pages
      .filter(([, bytes]) => overridesReferrerPolicy(new TextDecoder().decode(bytes)))
      .map(([path]) => path);
    expect(overriding).toEqual([]);
  });

  it(
    'current-gap: the Statehouse resolves through the 2020 list, the page names it, and no point leaks',
    async () => {
      const recordings = await loadCascadeRecordings();
      const server = await startServer(outDirectory, 'current-gap', webDatabaseUrl);
      try {
        const page = await postForm(server, formBody(STATEHOUSE_FIXTURE.input));
        expect(page.status).toBe(200);
        expect(page.html).toContain(
          'The Census Bureau&#39;s current address list did not include this address, so we found it in its 2020 Census address list.',
        );
        await expectWellFormedPage(page, 'current-gap resolved');
        await server.stop();
        expectNothingLeaked(server.output(), pointLeakFragments(recordings.statehousePoint));
        expect(requestLines(server.output())).toEqual([
          expect.objectContaining({
            outcome: 'resolved',
            benchmark: 'census2020',
            legislatorCount: 5,
          }),
        ]);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'census-down: 503 with the Census-down page and Retry-After, logged with err, nothing leaks',
    async () => {
      const server = await startServer(outDirectory, 'census-down', webDatabaseUrl);
      try {
        const page = await postForm(server, formBody(STATEHOUSE_FIXTURE.input));
        expect(page.status).toBe(503);
        expect(page.headers.get('retry-after')).toBe('120');
        expect(page.html).toContain(
          'We could not reach the U.S. Census Bureau&#39;s address service',
        );
        await expectWellFormedPage(page, 'census-down');
        await server.stop();
        expectNothingLeaked(server.output());
        const [line] = requestLines(server.output());
        expect(line).toMatchObject({ outcome: 'census-unavailable', httpStatus: 503 });
        expect(line?.['err']).toBeDefined();
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'census-slow: the deadline answers 503 instead of hanging, nothing leaks',
    async () => {
      const server = await startServer(outDirectory, 'census-slow', webDatabaseUrl);
      try {
        const page = await postForm(server, formBody(STATEHOUSE_FIXTURE.input));
        expect(page.status).toBe(503);
        await expectWellFormedPage(page, 'census-slow');
        await server.stop();
        expectNothingLeaked(server.output());
        expect(requestLines(server.output())).toEqual([
          expect.objectContaining({ outcome: 'census-unavailable', httpStatus: 503 }),
        ]);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'sets no cookie on any static page, asset or unknown path the built server serves (M2-03 T9)',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        const assetPaths = [...site.files.keys()].filter((path) => path.startsWith('_astro/'));
        const paths = [
          '/',
          '/lookup',
          '/methodology',
          '/methodology/contributor-license-agreement',
          '/methodology/trademark-policy',
          '/legislators',
          '/robots.txt',
          '/sitemap.xml',
          '/no-such-page',
          ...assetPaths.slice(0, 5).map((path) => `/${path}`),
        ];
        for (const path of paths) {
          for (const method of ['GET', 'HEAD']) {
            const response = await fetch(`${server.origin}${path}`, { method, redirect: 'manual' });
            await response.arrayBuffer();
            expect(response.status, `${method} ${path}`).toBeLessThan(500);
            expect(response.headers.get('set-cookie'), `${method} ${path}`).toBeNull();
          }
        }
        const methodology = await fetch(`${server.origin}/methodology`);
        expect(methodology.status).toBe(200);
        expect(await methodology.text()).toContain('<h1');
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it('serves the static form page as complete HTML whose form works without JavaScript', () => {
    const html = new TextDecoder().decode(site.files.get('lookup/index.html'));
    expect(html).toMatch(/<form method="post" action="\/lookup\/results"/);
    expect(html).toMatch(/<label[^>]*for="address"/);
    expect(html).toMatch(/<input[^>]*name="address"/);
    expect(html).toMatch(/<button[^>]*type="submit"/);
    const home = new TextDecoder().decode(site.files.get('index.html'));
    expect(home).toMatch(/<form method="post" action="\/lookup\/results"/);
    expect(home).not.toContain('<script');
  });
});
