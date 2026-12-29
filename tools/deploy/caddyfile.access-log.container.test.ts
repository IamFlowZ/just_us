/**
 * The privacy proof of the access log (M2-25 §8.2): the committed Caddyfile run for real in front of a
 * small release, with requests that try to get an address, an IP or a header into the log. Skipped when
 * Docker or the pinned images are not available locally. Throwaway containers and one throwaway network;
 * nothing published on the host.
 *
 * The lines Caddy writes here are the ingest fixture. To record it again:
 *   ACCESS_LOG_FIXTURE_OUTPUT=packages/ingest/src/page-views/fixtures/access-log.ndjson \
 *     npx vitest run tools/deploy/caddyfile.access-log.container.test.ts
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { REPOSITORY_ROOT } from './deploy-files.js';

const CADDY_IMAGE = 'caddy:2.11.9-alpine';
const NODE_IMAGE = 'node:24.24.0-bookworm-slim';
const SUFFIX = `${process.pid}-${Date.now()}`;
const NETWORK = `just-us-access-log-test-${SUFFIX}`;
const UPSTREAM = `just-us-access-log-upstream-${SUFFIX}`;
const CADDY = `just-us-access-log-caddy-${SUFFIX}`;
/** Has a dot, like the real site, so its referrers would pass the general pattern. */
const SITE_HOST = 'site-under-test.example';
const WWW_HOST = `www.${SITE_HOST}`;
const ACCESS_LOG = '/var/log/caddy/access.log';
const CALL_TIMEOUT_MS = 90_000;
const FIXTURE_OUTPUT = process.env['ACCESS_LOG_FIXTURE_OUTPUT'];

/** Sent with every request; none of it may appear anywhere. */
const MARKER = 'leak-marker-7413';
/** The invented address of the smoke check, as path text. Its rarest word is what the tests look for. */
const TYPED_ADDRESS = '/1%20Nonexistent%20Fixture%20Way';
/** The last part of a confirm or unsubscribe link: whoever has it can act for the subscriber (M4-01). */
const LINK_TOKEN = `canary-token-${'t'.repeat(30)}`;
const GOOGLE_REFERER = `https://WWW.Google.com/search?q=${MARKER}`;

const hasImage = (image: string): boolean =>
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const available = hasImage(CADDY_IMAGE) && hasImage(NODE_IMAGE);

function docker(args: readonly string[]) {
  return spawnSync('docker', [...args], { encoding: 'utf8', timeout: CALL_TIMEOUT_MS });
}

const UPSTREAM_SCRIPT = `
require('http').createServer((req, res) => { req.resume(); req.on('end', () => res.end('from-upstream')); })
  .listen(4321, '0.0.0.0');
`;

interface Probe {
  readonly path: string;
  readonly method?: string;
  readonly host?: string;
  readonly plainHttp?: boolean;
  /** Replaces the Google referrer; null sends none. */
  readonly referer?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

/**
 * Raw requests, one connection each and a pause between them, so that log lines are in request order.
 * Any method and any path are sent as given. Prints the client's own IPs and one status per probe.
 */
const CLIENT_SCRIPT = `
const specs = JSON.parse(process.argv[1]);
const ips = Object.values(require('os').networkInterfaces()).flat().filter((i) => !i.internal).map((i) => i.address);
(async () => {
  const statuses = [];
  for (const spec of specs) {
    const client = require(spec.plainHttp ? 'http' : 'https');
    statuses.push(await new Promise((resolve) => {
      const host = spec.host ?? '${SITE_HOST}';
      const req = client.request({
        host: '${CADDY}', port: spec.plainHttp ? 80 : 443, path: spec.path, method: spec.method ?? 'GET',
        servername: host, rejectUnauthorized: false, agent: false,
        headers: {
          host,
          'user-agent': '${MARKER}', cookie: 'id=${MARKER}', authorization: 'Bearer ${MARKER}',
          'x-forwarded-for': '198.51.100.77',
          ...(spec.referer === null ? {} : { referer: spec.referer ?? '${GOOGLE_REFERER}' }),
          ...(spec.body === undefined ? {} : { 'content-length': Buffer.byteLength(spec.body) }),
          ...spec.headers,
        },
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', (error) => resolve(String(error)));
      req.end(spec.body);
    }));
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  console.log(JSON.stringify({ ips, statuses }));
})();
`;

const clientOutputSchema = z.object({
  ips: z.array(z.string()),
  statuses: z.array(z.union([z.number(), z.string()])),
});

function send(probes: readonly Probe[]): z.infer<typeof clientOutputSchema> {
  const result = docker([
    'run',
    '--rm',
    '--network',
    NETWORK,
    NODE_IMAGE,
    'node',
    '-e',
    CLIENT_SCRIPT,
    JSON.stringify(probes),
  ]);
  return clientOutputSchema.parse(JSON.parse(result.stdout));
}

interface Case {
  readonly name: string;
  readonly probe: Probe;
  /** The line's added fields, exactly; a field not named here must be absent. */
  readonly line: Readonly<Record<string, string | number>>;
}

const GOOGLE = 'WWW.Google.com';
const page = (
  pageType: string,
  pagePath: string,
  extra: Readonly<Record<string, string | number>> = {},
) => ({
  status: 200,
  page_type: pageType,
  page_path: pagePath,
  method: 'GET',
  referrer_host: GOOGLE,
  ...extra,
});
/** A type without a path: Caddy writes an empty one, because `/index.html` itself exists. */
const noPath = (status: number, pageType: string, method = 'GET') => ({
  status,
  page_type: pageType,
  page_path: '',
  method,
  referrer_host: GOOGLE,
});
const withReferer = (name: string, referer: string | null, host: string): Case => ({
  name: `Referer ${name}`,
  probe: { path: '/lookup', referer },
  line: page('lookup', '/lookup', { referrer_host: host }),
});

const CASES: readonly Case[] = [
  { name: 'home', probe: { path: '/' }, line: page('home', '/') },
  {
    name: 'a bill page with a tracking query',
    probe: { path: `/bills/us/119/hr/1?fbclid=${MARKER}` },
    line: page('bill', '/bills/us/119/hr/1'),
  },
  {
    name: 'a legislator page',
    probe: { path: '/legislators/andre-carson' },
    line: page('legislator', '/legislators/andre-carson'),
  },
  {
    name: 'the address in an encoded query on the results path',
    probe: { path: '/lookup/results%3Faddress=1%20Nonexistent%20Fixture%20Way' },
    line: noPath(404, 'other'),
  },
  { name: 'the address as a path', probe: { path: TYPED_ADDRESS }, line: noPath(404, 'other') },
  {
    name: 'the address as a path with a trailing slash',
    probe: { path: `${TYPED_ADDRESS}/` },
    line: noPath(308, 'other'),
  },
  {
    name: 'the address over plain HTTP: the automatic redirect adds no field',
    probe: { path: TYPED_ADDRESS, plainHttp: true },
    line: { status: 308 },
  },
  {
    name: 'an address shaped like a legislator slug: no path, because no such page exists (the key is absent)',
    probe: { path: '/legislators/1-nonexistent-fixture-way' },
    line: { status: 404, page_type: 'legislator', method: 'GET', referrer_host: GOOGLE },
  },
  {
    name: 'the address on the www host',
    probe: { path: TYPED_ADDRESS, host: WWW_HOST },
    line: noPath(308, 'other'),
  },
  {
    name: 'the address in a query on the results route',
    probe: { path: '/lookup/results?address=1%20Nonexistent%20Fixture%20Way' },
    line: noPath(303, 'lookup_results'),
  },
  {
    name: 'the address in a posted form',
    probe: { path: '/lookup/results', method: 'POST', body: 'address=1+Nonexistent+Fixture+Way' },
    line: noPath(200, 'lookup_results', 'POST'),
  },
  {
    name: 'an email address in the posted sign-up form (M4-01)',
    probe: { path: '/subscribe', method: 'POST', body: 'email=resident%40example.invalid' },
    line: noPath(200, 'subscribe', 'POST'),
  },
  {
    name: 'a confirm link with its token (M4-01)',
    probe: { path: `/subscribe/confirm/${LINK_TOKEN}` },
    line: noPath(200, 'subscribe_confirm'),
  },
  {
    name: 'an unsubscribe link with its token and a tracking query (M4-01)',
    probe: { path: `/unsubscribe/${LINK_TOKEN}?utm=${MARKER}`, method: 'POST', body: 'a=b' },
    line: noPath(200, 'unsubscribe', 'POST'),
  },
  {
    name: 'TRACE',
    probe: { path: '/lookup/results', method: 'TRACE' },
    line: noPath(405, 'lookup_results', 'OTHER'),
  },
  {
    name: 'the address as the method',
    probe: { path: '/', method: '1-Nonexistent-Fixture-Way' },
    line: { ...page('home', '/'), status: 405, method: 'OTHER' },
  },
  {
    name: 'a path with an encoded newline and a forged line',
    probe: { path: '/x%0A%7B%22page_path%22:%22nonexistent%22%7D' },
    line: noPath(404, 'other'),
  },
  {
    name: 'a glob in a slug',
    probe: { path: '/legislators/*' },
    line: noPath(404, 'other'),
  },
  {
    name: 'HEAD',
    probe: { path: '/lookup', method: 'HEAD' },
    line: page('lookup', '/lookup', { method: 'HEAD' }),
  },
  {
    name: 'a revalidation answered 304',
    probe: { path: '/', headers: { 'if-modified-since': 'Fri, 31 Dec 2100 00:00:00 GMT' } },
    line: page('home', '/', { status: 304 }),
  },
  { name: 'an asset', probe: { path: '/_astro/app.abc123.js' }, line: noPath(200, 'asset') },
  {
    name: 'a link-preview image (M2-29)',
    probe: { path: '/share/bill-v1.png' },
    line: noPath(200, 'asset'),
  },
  withReferer('with a user and password', `https://${MARKER}:pw@www.google.com/`, ''),
  withReferer('naming an IP address', 'https://203.0.113.9/', ''),
  withReferer('of an Android app', `android-app://com.example.${MARKER}/`, ''),
  withReferer('not sent', null, ''),
  withReferer('from this site (same-origin, M2-30)', `https://${SITE_HOST}/bills/${MARKER}`, ''),
  withReferer('from www on this site', `https://${WWW_HOST}/`, ''),
  withReferer(
    'from this site in mixed case with a port',
    'https://Site-Under-TEST.example:443/',
    '',
  ),
  withReferer(
    'from a lookalike that starts with this host',
    `https://${SITE_HOST}.evil.example/`,
    `${SITE_HOST}.evil.example`,
  ),
  withReferer(
    'from a host that differs only where this one has a dot',
    'https://site-under-testxexample.example/',
    'site-under-testxexample.example',
  ),
];

/** After the upstream is stopped. */
const UPSTREAM_DOWN: Case = {
  name: 'the address in a posted form while Node is down',
  probe: { path: '/lookup/results', method: 'POST', body: 'address=1+Nonexistent+Fixture+Way' },
  line: noPath(503, 'lookup_results', 'POST'),
};

const CADDY_FIELDS = ['level', 'ts', 'logger', 'msg', 'duration', 'size'] as const;
const ADDED_FIELDS = ['status', 'page_type', 'page_path', 'method', 'referrer_host'] as const;
const lineSchema = z.record(z.string(), z.union([z.string(), z.number()]));

const readAccessLog = (): readonly string[] =>
  docker(['exec', CADDY, 'cat', ACCESS_LOG])
    .stdout.split('\n')
    .filter((line) => line !== '');

describe.skipIf(!available)(
  'the access log holds no visitor text (M2-25)',
  { timeout: CALL_TIMEOUT_MS * 2 },
  () => {
    let siteRoot = '';
    let lines: readonly string[] = [];
    let clientIps: readonly string[] = [];
    let statuses: readonly (number | string)[] = [];
    let caddyOwnLog = '';

    beforeAll(() => {
      const scratchRoot = join(REPOSITORY_ROOT, '.deploy-local');
      mkdirSync(scratchRoot, { recursive: true });
      siteRoot = mkdtempSync(join(scratchRoot, 'access-log-test-'));
      const write = (path: string, text: string): void => {
        const file = join(siteRoot, 'current', 'client', path);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, text);
      };
      write('index.html', 'HOME');
      write('404.html', 'NOT-FOUND-PAGE');
      write('lookup/index.html', 'LOOKUP-FORM');
      write('bills/us/119/hr/1/index.html', 'BILL-PAGE');
      write('legislators/andre-carson/index.html', 'LEGISLATOR-PAGE');
      write('_astro/app.abc123.js', 'console.x');
      write('share/bill-v1.png', 'PNG');

      docker(['network', 'create', NETWORK]);
      docker([
        ...['run', '-d', '--name', UPSTREAM, '--network', NETWORK],
        ...[NODE_IMAGE, 'node', '-e', UPSTREAM_SCRIPT],
      ]);
      const environment = [
        `SITE_ADDRESS=${SITE_HOST}`,
        `WWW_SITE_ADDRESS=${WWW_HOST}`,
        'CADDY_TLS=internal',
        'JUST_US_ENVIRONMENT=staging',
        `WEB_UPSTREAM=${UPSTREAM}:4321`,
        'SITE_DIR=/site',
      ];
      const started = docker([
        ...['run', '-d', '--name', CADDY, '--network', NETWORK],
        ...['-v', `${join(REPOSITORY_ROOT, 'deploy/caddy/Caddyfile')}:/etc/caddy/Caddyfile:ro`],
        ...['-v', `${siteRoot}:/site:ro`],
        ...environment.flatMap((entry) => ['-e', entry]),
        CADDY_IMAGE,
      ]);
      expect(started.status, started.stderr).toBe(0);
      // Wait for the listeners (internal CA issuance takes a moment).
      const ready = Array.from({ length: 40 }).some(() => {
        const [status] = send([{ path: '/' }]).statuses;
        if (status === 200) {
          return true;
        }
        spawnSync('sleep', ['1']);
        return false;
      });
      expect(ready, docker(['logs', CADDY]).stderr).toBe(true);

      const before = readAccessLog().length;
      const up = send(CASES.map(({ probe }) => probe));
      docker(['stop', '-t', '1', UPSTREAM]);
      const down = send([UPSTREAM_DOWN.probe]);
      spawnSync('sleep', ['1']);
      lines = readAccessLog().slice(before);
      statuses = [...up.statuses, ...down.statuses];
      clientIps = [...up.ips, ...down.ips];
      const ownLog = docker(['logs', CADDY]);
      caddyOwnLog = `${ownLog.stdout}${ownLog.stderr}`;
      if (FIXTURE_OUTPUT !== undefined) {
        writeFileSync(resolve(REPOSITORY_ROOT, FIXTURE_OUTPUT), `${lines.join('\n')}\n`);
      }
    }, CALL_TIMEOUT_MS * 3);

    afterAll(() => {
      docker(['rm', '-f', CADDY, UPSTREAM]);
      docker(['network', 'rm', NETWORK]);
      if (siteRoot !== '') {
        rmSync(siteRoot, { recursive: true, force: true });
      }
    });

    const all = [...CASES, UPSTREAM_DOWN];

    it('writes exactly one line per request', () => {
      expect(lines).toHaveLength(all.length);
      expect(statuses).toHaveLength(all.length);
    });

    it.each(all.map((testCase, index) => [testCase.name, index, testCase] as const))(
      '%s',
      (_name, index, testCase) => {
        const line = lineSchema.parse(JSON.parse(lines[index] ?? '{}'));
        const added = Object.fromEntries(
          ADDED_FIELDS.filter((field) => field in line).map((field) => [field, line[field]]),
        );
        expect(added).toEqual(testCase.line);
        expect(statuses[index]).toBe(testCase.line['status']);
      },
    );

    it('every key of every line is a known one', () => {
      const allowed = new Set<string>([...CADDY_FIELDS, ...ADDED_FIELDS]);
      const keys = lines.flatMap((line) => Object.keys(lineSchema.parse(JSON.parse(line))));
      expect([...new Set(keys)].filter((key) => !allowed.has(key))).toEqual([]);
    });

    it('neither the access log nor Caddy’s own log repeats anything the client sent', () => {
      expect(clientIps.length).toBeGreaterThan(0);
      for (const text of [lines.join('\n'), caddyOwnLog]) {
        expect(text).not.toMatch(/nonexistent/i);
        expect(text).not.toContain(MARKER);
        expect(text).not.toContain(LINK_TOKEN);
        expect(text).not.toContain('example.invalid');
        expect(text).not.toContain('198.51.100.77');
        for (const ip of clientIps) {
          expect(text).not.toContain(ip);
        }
      }
      expect(lines.join('\n')).not.toMatch(/(?:\d{1,3}\.){3}\d{1,3}/);
    });

    it('caddy validate with ACCESS_LOG_FILE set does not create the real log file', () => {
      const result = docker([
        ...['run', '--rm'],
        ...['-v', `${join(REPOSITORY_ROOT, 'deploy/caddy/Caddyfile')}:/etc/caddy/Caddyfile:ro`],
        ...['-e', 'ACCESS_LOG_FILE=/tmp/validate/access.log'],
        ...[CADDY_IMAGE, 'sh', '-c'],
        `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1
         test -e /tmp/validate/access.log && echo scratch-created
         test -e ${ACCESS_LOG} && echo REAL-CREATED || echo real-untouched`,
      ]);
      expect(result.stdout).toContain('Valid configuration');
      expect(result.stdout).toContain('scratch-created');
      expect(result.stdout).toContain('real-untouched');
    });
  },
);

describe.skipIf(available)('the access log holds no visitor text (skipped)', () => {
  it.skip(`needs Docker and the local images ${CADDY_IMAGE} and ${NODE_IMAGE}`, () => undefined);
});
