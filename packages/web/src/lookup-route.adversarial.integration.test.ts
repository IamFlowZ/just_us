/**
 * Adversarial tests of the built lookup server (M2-09), written from the acceptance criteria and
 * design v0.2. One fixture build (recorded Census answers only: nothing here ever reaches the real
 * Census, and every address is one of the design's invented fixture addresses), then the real
 * `scripts/serve-web.ts` server as a child process per scenario. Attacks: oversized chunked bodies, malformed
 * multipart, addresses in field names / Referer / Cookie / query strings on unknown routes, forged
 * cross-site posts, client aborts. Every byte of stdout/stderr and every response header is scanned.
 * Then toolchain plants: third-party script URLs and an island renderer that blows the budget.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { connect, createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { seedAll } from '@just-us/db';
import { useFreshTestDatabase } from '@just-us/db/testing';
import {
  findForbiddenFragments,
  findLocationLogKeys,
  insertStatehouseRoster,
  LOCATION_REQUEST_FRAGMENTS,
  NO_MATCH_FIXTURE,
  STATEHOUSE_ADDRESS_FRAGMENTS,
  STATEHOUSE_FIXTURE,
} from '@just-us/geo/testing';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditBuiltSite, auditPage } from '../scripts/audit-dist.js';
import { type BuiltSite, readBuiltSite } from '../scripts/built-site.js';
import { checkPageWeights, measurePageWeight } from '../scripts/check-page-weight.js';
import { PAGE_TYPES } from './server/page-types.js';
import { describeAxeFindings, runAxeOnHtml } from './testing/axe-in-jsdom.js';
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
const BUILDS = join(WEB_PACKAGE_ROOT, '.integration-builds');
const LOOPBACK = '127.0.0.1';
const BUILD_TIMEOUT_MILLIS = 180_000;
const SCENARIO_TIMEOUT_MILLIS = 60_000;
/** Per process: roles are cluster-wide, so another worktree's run never drops this one. */
const ROLE = perProcessTestWebLoginRole('justus_web_m2_09_adv', 'integration-only-password-9c1d');

interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly rawHeaders: string;
  readonly body: string;
}

interface Server {
  readonly origin: string;
  readonly port: number;
  readonly output: () => string;
  readonly stop: () => Promise<void>;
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
): Promise<Server> {
  const port = await freePort();
  const chunks: string[] = [];
  const child: ChildProcess = spawn(process.execPath, [SERVE_WEB, outDirectory], {
    cwd: WEB_PACKAGE_ROOT,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      HOST: LOOPBACK,
      PORT: String(port),
      WEB_DATABASE_URL: webDatabaseUrl,
      LOOKUP_FIXTURE_SCENARIO: scenario,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no start:\n${chunks.join('')}`)), 20_000);
    const onData = (data: Buffer): void => {
      chunks.push(data.toString('utf8'));
      if (/Server listening on/.test(chunks.join(''))) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`exited ${code}:\n${chunks.join('')}`));
    });
  });
  return {
    origin: `http://${LOOPBACK}:${port}`,
    port,
    output: () => chunks.join(''),
    stop: async () => {
      child.kill('SIGTERM');
      await exited;
    },
  };
}

/** Raw HTTP, so headers and chunked bodies are exactly what the test says. */
function send(
  server: Server,
  options: {
    readonly method?: string;
    readonly path?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string | readonly string[];
    readonly abortAfterMillis?: number;
  },
): Promise<Reply | 'aborted'> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: LOOPBACK,
        port: server.port,
        method: options.method ?? 'POST',
        path: options.path ?? '/lookup/results',
        headers: options.headers ?? {},
      },
      (response) => {
        const parts: Buffer[] = [];
        response.on('data', (part: Buffer) => parts.push(part));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            rawHeaders: response.rawHeaders.join('\n'),
            body: Buffer.concat(parts).toString('utf8'),
          }),
        );
      },
    );
    request.on('error', (error) => {
      if (options.abortAfterMillis !== undefined) {
        resolve('aborted');
      } else {
        reject(error);
      }
    });
    if (options.abortAfterMillis !== undefined) {
      setTimeout(() => request.destroy(), options.abortAfterMillis);
    }
    const body = options.body;
    if (body === undefined) {
      request.end();
    } else if (typeof body === 'string') {
      request.end(body);
    } else {
      for (const part of body) {
        request.write(part);
      }
      request.end();
    }
  });
}

const FORM = { 'content-type': 'application/x-www-form-urlencoded' } as const;
const formBody = (address: string): string => new URLSearchParams({ address }).toString();

function expectReply(reply: Reply | 'aborted'): Reply {
  if (reply === 'aborted') {
    throw new Error('request was aborted');
  }
  return reply;
}

function multipart(fields: readonly (readonly [string, string])[], boundary = 'XBOUNDARYX') {
  const body = `${fields
    .map(
      ([name, value]) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    )
    .join('')}--${boundary}--\r\n`;
  return { 'content-type': `multipart/form-data; boundary=${boundary}`, body };
}

const scannable = (output: string): string =>
  output
    .split('\n')
    .map((line) => line.replace(/"time":"[^"]*"/, '').replace(/^\d{2}:\d{2}:\d{2} /, ''))
    .join('\n');

const FORBIDDEN_FRAGMENTS: readonly string[] = [
  STATEHOUSE_FIXTURE.input,
  STATEHOUSE_FIXTURE.expected.matchedAddress,
  NO_MATCH_FIXTURE.input,
  encodeURIComponent(STATEHOUSE_FIXTURE.input),
  encodeURIComponent(NO_MATCH_FIXTURE.input),
  ...STATEHOUSE_ADDRESS_FRAGMENTS,
  ...LOCATION_REQUEST_FRAGMENTS,
  'nonexistent',
];

function expectNoLeak(label: string, text: string): void {
  expect(findForbiddenFragments(scannable(text), FORBIDDEN_FRAGMENTS), label).toEqual([]);
}

describe('adversarial: the lookup server (M2-09)', () => {
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  let webDatabaseUrl = '';
  let outDirectory = '';
  let site: BuiltSite;

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      testDatabase.connectionString,
      ROLE,
    );
    await mkdir(BUILDS, { recursive: true });
    outDirectory = await mkdtemp(join(BUILDS, 'adv-'));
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
        },
      },
    );
    site = await readBuiltSite(join(outDirectory, 'client'));
  }, BUILD_TIMEOUT_MILLIS);

  afterAll(async () => {
    if (outDirectory !== '') {
      await rm(outDirectory, { recursive: true, force: true });
    }
    await dropTestWebLoginRole(testDatabase.pool, ROLE);
  });

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db);
  });

  it(
    'privacy: hostile requests leak nothing to stdout, stderr, headers or bodies',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        const replies = new Map<string, Reply>();
        const attack = async (label: string, options: Parameters<typeof send>[1]) => {
          const reply = expectReply(await send(server, options));
          replies.set(label, reply);
          return reply;
        };
        const queryOfAddress = `?address=${encodeURIComponent(STATEHOUSE_FIXTURE.input)}`;

        // Oversized chunked body (no Content-Length): 413, not 500, not a crash.
        const chunked = await attack('chunked-413', {
          headers: { ...FORM, 'transfer-encoding': 'chunked' },
          body: [
            `address=${encodeURIComponent(STATEHOUSE_FIXTURE.input)}&pad=`,
            'x'.repeat(40_000),
          ],
        });
        expect(chunked.status).toBe(413);
        // Declared oversized Content-Length.
        const declared = await attack('declared-413', {
          headers: FORM,
          body: formBody(STATEHOUSE_FIXTURE.input) + '&pad=' + 'y'.repeat(20_000),
        });
        expect(declared.status).toBe(413);

        // Malformed multipart variants.
        for (const [label, headers, body] of [
          ['mp-no-boundary', { 'content-type': 'multipart/form-data' }, STATEHOUSE_FIXTURE.input],
          [
            'mp-bad-boundary',
            { 'content-type': 'multipart/form-data; boundary=ZZ' },
            `--QQ\r\nContent-Disposition: form-data; name="address"\r\n\r\n${STATEHOUSE_FIXTURE.input}\r\n--QQ--`,
          ],
          [
            'mp-truncated',
            { 'content-type': 'multipart/form-data; boundary=ZZ' },
            `--ZZ\r\nContent-Disposition: form-data; name="address"\r\n\r\n${STATEHOUSE_FIXTURE.input}`,
          ],
        ] as const) {
          const reply = await attack(label, { headers, body });
          expect(reply.status, label).toBeGreaterThanOrEqual(400);
          expect(reply.status, label).toBeLessThan(500);
        }

        // An address in a field NAME, a duplicate field, and a file part.
        const named = multipart([[STATEHOUSE_FIXTURE.input, 'x']]);
        const byName = await attack('field-name', {
          headers: { 'content-type': named['content-type'] },
          body: named.body,
        });
        expect(byName.status).toBe(422);
        const dup = multipart([
          ['address', STATEHOUSE_FIXTURE.input],
          ['address', NO_MATCH_FIXTURE.input],
        ]);
        expect(
          (
            await attack('dup', {
              headers: { 'content-type': dup['content-type'] },
              body: dup.body,
            })
          ).status,
        ).toBe(422);

        // The address in headers a proxy or browser sends.
        const viaHeaders = await attack('headers', {
          headers: {
            ...FORM,
            referer: `${server.origin}/lookup${queryOfAddress}`,
            cookie: `address=${encodeURIComponent(STATEHOUSE_FIXTURE.input)}`,
            'x-forwarded-for': STATEHOUSE_FIXTURE.input,
            'x-forwarded-host': STATEHOUSE_FIXTURE.input,
            'user-agent': STATEHOUSE_FIXTURE.input,
          },
          body: formBody(NO_MATCH_FIXTURE.input),
        });
        expect([200, 400]).toContain(viaHeaders.status);

        // An address in the query string of the real route, and of routes that do not exist.
        const queried = await attack('query-on-post', {
          headers: FORM,
          path: `/lookup/results${queryOfAddress}`,
          body: formBody(STATEHOUSE_FIXTURE.input),
        });
        expect([queried.status, queried.headers['location']]).toEqual([303, '/lookup']);
        expect(queried.body).toBe('');
        for (const path of [
          `/lookup/resultsx${queryOfAddress}`,
          `/lookup/results/%E0%A4%A${queryOfAddress}`,
          `//lookup/results${queryOfAddress}`,
          `/lookup/results;${encodeURIComponent(STATEHOUSE_FIXTURE.input)}`,
          `/${encodeURIComponent(STATEHOUSE_FIXTURE.input)}`,
        ]) {
          const reply = await attack(`unknown:${path}`, {
            headers: FORM,
            path,
            body: formBody(STATEHOUSE_FIXTURE.input),
          });
          expect(reply.status, path).toBeLessThan(600);
          expect(reply.body, path).not.toContain('WASHINGTON');
        }

        // GET and HEAD with the address in the query: 303 to the bare form, empty body.
        for (const method of ['GET', 'HEAD']) {
          const reply = await attack(`${method}-query`, {
            method,
            path: `/lookup/results${queryOfAddress}`,
          });
          expect([reply.status, reply.headers['location']], method).toEqual([303, '/lookup']);
          expect(reply.body, method).toBe('');
        }
        // Other methods.
        for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
          const reply = await attack(method, {
            method,
            headers: FORM,
            ...(method === 'PUT' || method === 'PATCH'
              ? { body: formBody(STATEHOUSE_FIXTURE.input) }
              : {}),
          });
          expect(reply.status, method).toBe(405);
          expect(reply.headers['allow'], method).toBe('POST');
        }
        // A forged cross-site post (Astro's checkOrigin runs before our code).
        const forged = await attack('cross-site', {
          headers: {
            ...FORM,
            origin: 'http://evil.example',
            'sec-fetch-site': 'cross-site',
          },
          body: formBody(STATEHOUSE_FIXTURE.input),
        });
        expect(forged.status).toBe(403);
        // Wrong content type, with the address in the body.
        expect(
          (
            await attack('json', {
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ address: STATEHOUSE_FIXTURE.input }),
            })
          ).status,
        ).toBe(415);

        // Every response: no address fragment anywhere, Location only on the 303s and only '/lookup'.
        for (const [label, reply] of replies) {
          expectNoLeak(`${label} headers`, reply.rawHeaders);
          if (!label.startsWith('unknown:')) {
            // The form's own hint ("For example: <the Statehouse>") may appear once, and twice on the no-match page (guidance example too); an echo adds one more.
            expect(
              reply.body.split(STATEHOUSE_FIXTURE.input).length - 1,
              `${label} body`,
            ).toBeLessThanOrEqual(label === 'headers' ? 2 : 1);
            expect(reply.body.includes(NO_MATCH_FIXTURE.input), `${label} body`).toBe(false);
          }
          const location = reply.headers['location'];
          if (reply.status === 303) {
            expect(location, label).toBe('/lookup');
          } else {
            expect(location, label).toBeUndefined();
          }
        }
        // Observed: the 303s carry only Location (no Cache-Control); 303 is not heuristically cacheable.
        // Every lookup-route page response carries no-store and noindex (redirects reported below).
        for (const label of ['chunked-413', 'declared-413', 'field-name', 'dup', 'json', 'PUT']) {
          const reply = replies.get(label);
          expect(reply?.headers['cache-control'], label).toBe('no-store');
          expect(reply?.headers['x-robots-tag'], label).toBe('noindex');
        }

        await server.stop();
        const output = server.output();
        expectNoLeak('server output', output);
        const lines = output
          .split('\n')
          .filter((line) => line.startsWith('{'))
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(findLocationLogKeys(lines)).toEqual([]);
        expect(output).not.toMatch(/Could not render|Unhandled rejection|TypeError|at .*\.mjs:\d+/);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  // Was KNOWN DEFECT D2: Astro's trailing-slash redirect (trailingSlash: 'never') answered
  // POST /lookup/results/?address=... with 308 and Location: /lookup/results?address=..., before any
  // of our code ran. Fixed by trailingSlash 'ignore' and src/fetch.ts (server/no-echo-fetch.ts).
  it(
    'a trailing-slash POST with an address in the query is not echoed in Location (was defect D2)',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        const reply = expectReply(
          await send(server, {
            headers: FORM,
            path: `/lookup/results/?address=${encodeURIComponent(STATEHOUSE_FIXTURE.input)}`,
            body: formBody(STATEHOUSE_FIXTURE.input),
          }),
        );
        expectNoLeak('trailing slash headers', reply.rawHeaders);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'no response header, and no redirect body, ever echoes the request URL (any path, any method)',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        const query = `?address=${encodeURIComponent(STATEHOUSE_FIXTURE.input)}`;
        const twoFields = `${query}&next=${encodeURIComponent(NO_MATCH_FIXTURE.input)}`;
        // Every path shape this suite requests, plus every trailing-slash and duplicate-slash variant
        // of the real routes, static and on demand, and of paths that do not exist.
        const paths = [
          '/lookup/results',
          '/lookup/results/',
          '/lookup/results//',
          '//lookup/results',
          '//lookup//results/',
          '/lookup/resultsx',
          '/lookup/results/%E0%A4%A',
          '/lookup',
          '/lookup/',
          '/lookup//',
          '/',
          '//',
          '/404',
          '/nope',
          '/nope/',
          '/nope//',
          '/_astro/',
          `/${encodeURIComponent(STATEHOUSE_FIXTURE.input)}/`,
        ];
        const failures: string[] = [];
        for (const path of paths) {
          for (const suffix of [query, twoFields]) {
            for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'OPTIONS']) {
              const reply = expectReply(
                await send(server, {
                  method,
                  path: `${path}${suffix}`,
                  headers: FORM,
                  ...(method === 'POST' || method === 'PUT'
                    ? { body: formBody(STATEHOUSE_FIXTURE.input) }
                    : {}),
                }),
              );
              const label = `${method} ${path}${suffix}`;
              const leaked = findForbiddenFragments(reply.rawHeaders, FORBIDDEN_FRAGMENTS);
              if (leaked.length > 0) {
                failures.push(`${label} → ${reply.status} headers carry ${leaked.join(', ')}`);
              }
              if (reply.status >= 300 && reply.status < 400 && reply.body !== '') {
                failures.push(`${label} → ${reply.status} redirect has a body`);
              }
              const location = reply.headers['location'];
              if (typeof location === 'string' && /[?#]/.test(location)) {
                failures.push(`${label} → Location ${location.split(/[?#]/)[0]} carries a query`);
              }
            }
          }
        }
        expect(failures).toEqual([]);
        await server.stop();
        expectNoLeak('server output', server.output());
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS * 2,
  );

  it(
    'TRACE, TRACK, CONNECT and an invalid method token with an address in the query never reach the adapter (review MAJOR 1)',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      /** A raw request line, so methods `http.request` would refuse are sent exactly as written. */
      const raw = (requestLine: string): Promise<string> =>
        new Promise((resolve) => {
          const socket = connect(server.port, LOOPBACK);
          const parts: Buffer[] = [];
          const finish = (): void => resolve(Buffer.concat(parts).toString('utf8'));
          socket.setTimeout(3_000, () => socket.destroy());
          socket.on('data', (part: Buffer) => parts.push(part));
          socket.on('close', finish);
          socket.on('error', () => undefined);
          socket.write(
            `${requestLine}\r\nHost: ${LOOPBACK}:${server.port}\r\nConnection: close\r\n\r\n`,
          );
        });
      try {
        const query = `?address=${encodeURIComponent(STATEHOUSE_FIXTURE.input)}`;
        const replies = new Map<string, string>();
        for (const requestLine of [
          `TRACE /lookup/results${query} HTTP/1.1`,
          `TRACE /anything${query} HTTP/1.1`,
          `TRACK /lookup/results${query} HTTP/1.1`,
          `CONNECT 127.0.0.1:443${query} HTTP/1.1`,
          `G@T /lookup/results${query} HTTP/1.1`,
          `PROPFIND /lookup/results${query} HTTP/1.1`,
        ]) {
          replies.set(requestLine.split(' ')[0] ?? '', await raw(requestLine));
        }
        for (const [method, reply] of replies) {
          expectNoLeak(`${method} reply`, reply);
          const status = /^HTTP\/1\.1 (\d{3})/.exec(reply)?.[1];
          // A bare refusal (405 from our server, 400 from Node's parser) or a closed tunnel.
          if (status !== undefined) {
            expect(['400', '405'], method).toContain(status);
          } else {
            expect(method).toBe('CONNECT');
          }
        }
        expect(replies.get('TRACE')).toMatch(/^HTTP\/1\.1 405/);
        await server.stop();
        const output = server.output();
        expectNoLeak('server output', output);
        expect(output).not.toMatch(/Could not render|Unhandled rejection|TypeError/);
        expect(output).not.toContain('address lookup request finished');
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'a client that hangs up mid-lookup is logged client-gone, with nothing leaked',
    async () => {
      const server = await startServer(outDirectory, 'census-slow', webDatabaseUrl);
      try {
        const result = await send(server, {
          headers: FORM,
          body: formBody(STATEHOUSE_FIXTURE.input),
          abortAfterMillis: 300,
        });
        expect(result).toBe('aborted');
        // The fixture deadline is 2 s; the abort is at 0.3 s. Wait for the server's one log line.
        const deadline = Date.now() + 6_000;
        while (
          !server.output().includes('address lookup request finished') &&
          Date.now() < deadline
        ) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await server.stop();
        const output = server.output();
        const record = output
          .split('\n')
          .filter((line) => line.includes('address lookup request finished'))
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(record.map((line) => line['outcome'])).toEqual(['client-gone']);
        expectNoLeak('abort output', output);
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  it(
    'the real pages: labels and describedby resolve, axe is clean, the static form needs no script',
    async () => {
      const server = await startServer(outDirectory, 'normal', webDatabaseUrl);
      try {
        const pages = new Map<string, string>();
        for (const [label, address] of [
          ['resolved', STATEHOUSE_FIXTURE.input],
          ['no-match', NO_MATCH_FIXTURE.input],
          ['empty', '   '],
          ['too-long', 'a'.repeat(101)],
        ] as const) {
          const reply = expectReply(await send(server, { headers: FORM, body: formBody(address) }));
          pages.set(label, reply.body);
        }
        for (const [label, html] of pages) {
          const findings = await runAxeOnHtml(html);
          expect(findings, `${label}: ${describeAxeFindings(findings)}`).toEqual([]);
          const document = new JSDOM(html).window.document;
          // No script on any on-demand page: they are plain HTML and plain forms.
          // (The resolved page has none; the pages that show the form again carry only its island.)
          if (label === 'resolved') {
            expect(document.querySelectorAll('script, astro-island').length, label).toBe(0);
          }
          for (const element of document.querySelectorAll('[aria-describedby]')) {
            for (const id of (element.getAttribute('aria-describedby') ?? '').split(/\s+/)) {
              expect(document.getElementById(id), `${label}: #${id}`).not.toBeNull();
            }
          }
          for (const input of document.querySelectorAll('input:not([type=hidden])')) {
            const id = input.getAttribute('id') ?? '';
            expect(id, label).not.toBe('');
            expect(document.querySelector(`label[for="${id}"]`), `${label} label`).not.toBeNull();
          }
          const form = document.querySelector('form');
          if (form !== null) {
            expect(form.getAttribute('method'), label).toBe('post');
            expect(form.getAttribute('action'), label).toBe('/lookup/results');
            expect(form.hasAttribute('novalidate'), label).toBe(false);
          }
        }
        // The invalid pages mark the field and summarise the error where focus can reach it.
        for (const label of ['empty', 'too-long']) {
          const document = new JSDOM(pages.get(label) ?? '').window.document;
          const input = document.querySelector('#address');
          expect(input?.getAttribute('aria-invalid'), label).toBe('true');
          expect(input?.getAttribute('aria-describedby') ?? '', label).toContain('address-error');
          expect(document.title, label).toMatch(/^Error:/);
        }
        // The input is never echoed back into the form value or the page (resolved page shows only
        // the Census's matched address, once).
        expect(pages.get('no-match') ?? '').not.toContain(NO_MATCH_FIXTURE.input);
        expect(pages.get('empty') ?? '').not.toMatch(/value="\s*"/);

        // The ZIP notice appears only when the ZIP differs: the recorded input and its match agree.
        expect(pages.get('resolved') ?? '').not.toMatch(
          /ZIP code (was|has been) (changed|corrected)/i,
        );

        // The static form page and the home page.
        const staticForm = new TextDecoder().decode(site.files.get('lookup/index.html'));
        const formDocument = new JSDOM(staticForm).window.document;
        const input = formDocument.querySelector('input[name="address"]');
        expect(input?.hasAttribute('required')).toBe(true);
        expect(formDocument.querySelector('form')?.hasAttribute('novalidate')).toBe(false);
        for (const id of (input?.getAttribute('aria-describedby') ?? '').split(/\s+/)) {
          expect(formDocument.getElementById(id), id).not.toBeNull();
        }
        expect(
          formDocument.querySelector(`label[for="${input?.getAttribute('id')}"]`),
        ).not.toBeNull();
        const home = new TextDecoder().decode(site.files.get('index.html'));
        expect(
          new JSDOM(home).window.document.querySelectorAll('script, astro-island'),
        ).toHaveLength(0);
        const homeForm = new JSDOM(home).window.document.querySelector('form');
        expect(homeForm?.getAttribute('action')).toBe('/lookup/results');
        expect(homeForm?.getAttribute('method')).toBe('post');
        expect(homeForm?.querySelector('input[name="address"]')?.hasAttribute('required')).toBe(
          true,
        );
      } finally {
        await server.stop();
      }
    },
    SCENARIO_TIMEOUT_MILLIS,
  );

  describe('toolchain plants (AC 5): the audit and the weight check must fail', () => {
    const lookupHtml = (): string => new TextDecoder().decode(site.files.get('lookup/index.html'));
    const withLookupHtml = (html: string): BuiltSite => ({
      files: new Map([...site.files, ['lookup/index.html', new TextEncoder().encode(html)]]),
    });
    const checks = (candidate: BuiltSite): string[] =>
      auditPage(
        candidate,
        'lookup/index.html',
        new TextDecoder().decode(candidate.files.get('lookup/index.html')),
        PAGE_TYPES.lookup,
      ).map((failure) => failure.check);

    it('the unmodified fixture build passes both checks (control)', () => {
      expect(checks(site)).toEqual([]);
      expect(checkPageWeights(site, PAGE_TYPES).failures).toEqual([]);
      expect(auditBuiltSite(site, PAGE_TYPES)).toEqual([]);
    });

    it.each([
      ['an absolute third-party script', '<script src="https://cdn.example/x.js"></script>'],
      ['a protocol-relative script', '<script src="//cdn.example/x.js"></script>'],
      ['a same-origin script outside /_astro/', '<script src="/vendor/x.js"></script>'],
      [
        'a module script from elsewhere',
        '<script type="module" src="https://cdn.example/m.js"></script>',
      ],
      [
        'an inline script that imports a URL',
        '<script>import("https://cdn.example/x.js")</script>',
      ],
      ['an inline fetch to another host', '<script>fetch("//telemetry.example/p")</script>'],
      [
        'an island whose component is third-party',
        '<astro-island component-url="https://cdn.example/f.js" renderer-url="/_astro/none.js" client="idle"></astro-island>',
      ],
    ])('audit fails on %s', (_label, planted) => {
      const html = lookupHtml().replace('</body>', `${planted}</body>`);
      expect(html).not.toBe(lookupHtml());
      const failures = checks(withLookupHtml(html));
      expect(failures.length, planted).toBeGreaterThan(0);
    });

    // Was KNOWN DEFECT D1: the audit inspected scripts only. It now fails third-party links and CSS.
    it.each([
      [
        'a third-party stylesheet',
        '<link rel="stylesheet" href="https://fonts.example/css?family=X">',
      ],
      [
        'a third-party preloaded font',
        '<link rel="preload" as="font" href="https://fonts.example/x.woff2" crossorigin>',
      ],
    ])('audit fails on %s (was defect D1)', (_label, planted) => {
      const html = lookupHtml().replace('</head>', `${planted}</head>`);
      // Recorded as a defect if this passes: AC 5 says fonts are self-hosted, no third-party scripts.
      expect(checks(withLookupHtml(html)).length).toBeGreaterThan(0);
    });

    function rendererPath(): string {
      const url = /renderer-url="([^"]+)"/.exec(lookupHtml())?.[1];
      if (url === undefined) {
        throw new Error('the lookup page has no island renderer');
      }
      return url.split('?')[0]?.replace(/^\//, '') ?? '';
    }
    function incompressible(kibibytes: number): Uint8Array {
      const bytes = new Uint8Array(kibibytes * 1024);
      let state = 0x9e3779b9;
      for (let index = 0; index < bytes.length; index += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        bytes[index] = state >>> 24;
      }
      return bytes;
    }
    const weightOf = (candidate: BuiltSite): { bytes: number; budget: number } => {
      const html = new TextDecoder().decode(candidate.files.get('lookup/index.html'));
      const weight = measurePageWeight(
        candidate,
        'lookup/index.html',
        html,
        'lookup',
        PAGE_TYPES.lookup,
      );
      return { bytes: weight.documentBytes, budget: weight.documentBudgetBytes };
    };

    it('an island renderer that grows past 90 KiB fails the weight check', () => {
      const files = new Map(site.files);
      const path = rendererPath();
      const original = site.files.get(path) ?? new Uint8Array();
      const blob = incompressible(100);
      files.set(
        path,
        Uint8Array.from([
          ...original,
          ...new TextEncoder().encode('/*'),
          ...blob.map((b) => (b === 42 ? 43 : b)),
          ...new TextEncoder().encode('*/'),
        ]),
      );
      const { bytes, budget } = weightOf({ files });
      expect(bytes).toBeGreaterThan(budget);
      expect(checkPageWeights({ files }, PAGE_TYPES).failures.map((f) => f.relativePath)).toContain(
        'lookup/index.html',
      );
    });

    it.each([
      ['a static import', 'import"./planted-big.js";'],
      ['a re-export', 'export*from"./planted-big.js";'],
      ['a literal dynamic import', 'import("./planted-big.js");'],
    ])('weight reaches a heavy module through %s from the renderer', (_label, statement) => {
      const files = new Map(site.files);
      const path = rendererPath();
      const directory = path.slice(0, path.lastIndexOf('/') + 1);
      files.set(`${directory}planted-big.js`, incompressible(100));
      files.set(
        path,
        new TextEncoder().encode(`${statement}${new TextDecoder().decode(site.files.get(path))}`),
      );
      const { bytes, budget } = weightOf({ files });
      expect(bytes).toBeGreaterThan(budget);
    });

    it('an import of a file that does not exist fails the audit instead of being ignored', () => {
      const files = new Map(site.files);
      const path = rendererPath();
      files.set(
        path,
        new TextEncoder().encode(
          `import"./missing-chunk.js";${new TextDecoder().decode(site.files.get(path))}`,
        ),
      );
      expect(checks({ files })).toContain('unresolved-module');
    });

    it('html-validate keeps every rule on except the five reviewed ones', async () => {
      const config = JSON.parse(
        await readFile(join(WEB_PACKAGE_ROOT, '.htmlvalidate.json'), 'utf8'),
      ) as { extends: string[]; rules: Record<string, unknown> };
      expect(config.extends).toEqual(['html-validate:recommended', 'html-validate:document']);
      expect(
        Object.entries(config.rules)
          .filter(([, value]) => value === 'off')
          .map(([name]) => name)
          .sort(),
      ).toEqual(['no-trailing-whitespace', 'require-sri', 'valid-autocomplete', 'void-style']);
      expect(Object.keys(config.rules).sort()).toEqual([
        'heading-level',
        'no-trailing-whitespace',
        'require-sri',
        'valid-autocomplete',
        'void-style',
      ]);
    });
  });
});
