/**
 * Adversarial privacy probes of the access log (M2-25 AC 1), independent of the fixture cases: each request
 * carries its own token, so a leak names the request that caused it. The committed Caddyfile (or
 * CADDYFILE_UNDER_TEST) runs in a throwaway container with a throwaway network; nothing is published.
 * Both the access log and Caddy's own stderr (journald on the box) are searched.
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
const NETWORK = `just-us-probe-test-${SUFFIX}`;
const CADDY = `just-us-probe-caddy-${SUFFIX}`;
const SITE_HOST = 'site-under-test.example';
const ACCESS_LOG = '/var/log/caddy/access.log';
const CALL_TIMEOUT_MS = 90_000;
const CADDYFILE = resolve(
  REPOSITORY_ROOT,
  process.env['CADDYFILE_UNDER_TEST'] ?? 'deploy/caddy/Caddyfile',
);

const hasImage = (image: string): boolean =>
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const available = hasImage(CADDY_IMAGE) && hasImage(NODE_IMAGE);
const docker = (args: readonly string[]) =>
  spawnSync('docker', [...args], {
    encoding: 'utf8',
    timeout: CALL_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
  });

interface Probe {
  readonly name: string;
  /** Contains TOKEN, replaced by this probe's own `nonexistent<n>x`. */
  readonly path: string;
  readonly method?: string;
  readonly host?: string;
  readonly plainHttp?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

const LONG = 'a'.repeat(300);
const PROBES: readonly Probe[] = [
  { name: '%3F query on results', path: '/lookup/results%3Faddress=TOKEN' },
  { name: '%3f query on results', path: '/lookup/results%3faddress=TOKEN' },
  { name: 'double-encoded query', path: '/lookup/results%253Faddress=TOKEN' },
  { name: '%3F query on a built page', path: '/legislators/andre-carson%3Faddress=TOKEN' },
  { name: '%23 fragment', path: '/lookup%23TOKEN' },
  { name: 'semicolon parameter', path: '/lookup;address=TOKEN' },
  { name: 'unbuilt legislator slug', path: '/legislators/1-TOKEN-fixture-way' },
  { name: 'unbuilt methodology slug', path: '/methodology/1-TOKEN-fixture-way' },
  { name: 'bill-shaped address', path: '/bills/in/TOKEN/way/46999' },
  { name: 'vote-shaped address', path: '/votes/in/TOKEN/house/46999' },
  { name: 'asset-shaped address', path: '/_astro/1-TOKEN-fixture-way' },
  { name: 'raw percent-encoded unicode', path: '/%E4%B8%80%C3%A9-TOKEN' },
  { name: 'percent-encoded letters of a slug', path: '/legislators/%31-%54OKEN' },
  { name: '// prefix', path: '//1%20TOKEN%20Fixture%20Way' },
  { name: '// prefix before a page', path: '//legislators/TOKEN' },
  { name: '.. traversal', path: '/legislators/andre-carson/../../1%20TOKEN' },
  { name: 'encoded .. traversal', path: '/legislators/..%2f..%2f1-TOKEN' },
  { name: 'slug then traversal to a built page', path: '/legislators/TOKEN/../andre-carson' },
  { name: 'trailing slash with odd characters', path: '/1%3FTOKEN/' },
  { name: 'long path', path: `/TOKEN/${'b'.repeat(6000)}` },
  { name: 'slug longer than a file name may be', path: `/legislators/TOKEN-${LONG}` },
  { name: 'path segment longer than a file name may be', path: `/TOKEN-${LONG}` },
  { name: 'TRACE with the address', path: '/1%20TOKEN', method: 'TRACE' },
  { name: 'TRACK with the address', path: '/1%20TOKEN', method: 'TRACK' },
  { name: 'address as method on a page', path: '/', method: '1-TOKEN-Way' },
  { name: 'address as method on results', path: '/lookup/results', method: 'TOKEN-Way' },
  {
    name: 'address in headers',
    path: '/',
    headers: {
      'x-address': '1 TOKEN',
      'user-agent': 'TOKEN',
      cookie: 'a=TOKEN',
      'accept-language': 'TOKEN',
    },
  },
  {
    name: 'address in the Referer path and query',
    path: '/',
    headers: { referer: 'https://www.example.org/TOKEN?address=TOKEN#TOKEN' },
  },
  {
    name: 'address as Referer userinfo',
    path: '/',
    headers: { referer: 'https://TOKEN@www.example.org/' },
  },
  {
    name: 'oversized Referer label',
    path: '/',
    headers: { referer: `https://TOKEN${LONG}.example.org/` },
  },
  { name: 'address as Host over TLS', path: '/1%20TOKEN', host: '1-TOKEN-way.example' },
  { name: 'address in the path, unknown Host over TLS', path: '/1%20TOKEN', host: '203.0.113.9' },
  {
    name: 'address in the path, unknown Host over http',
    path: '/1%20TOKEN',
    host: 'other.example',
    plainHttp: true,
  },
  {
    name: 'address in the path, IP Host over http',
    path: '/lookup/results?address=1%20TOKEN',
    host: '203.0.113.9',
    plainHttp: true,
  },
  {
    name: 'address as method, unknown Host over http',
    path: '/',
    host: 'other.example',
    method: 'TOKEN-Way',
    plainHttp: true,
  },
  { name: 'address in the path over http', path: '/1%20TOKEN', plainHttp: true },
  {
    name: 'site host with a trailing dot over http',
    path: '/1%20TOKEN',
    host: `${SITE_HOST}.`,
    plainHttp: true,
  },
  { name: 'site host with a trailing dot over TLS', path: '/1%20TOKEN', host: `${SITE_HOST}.` },
  {
    name: 'site host in capitals over http',
    path: '/1%20TOKEN',
    host: 'SITE-UNDER-TEST.EXAMPLE',
    plainHttp: true,
  },
];

const tokenOf = (index: number): string => `nonexistent${index}x`;

const CLIENT_SCRIPT = `
const specs = JSON.parse(process.argv[1]);
(async () => {
  const statuses = [];
  for (const spec of specs) {
    const client = require(spec.plainHttp ? 'http' : 'https');
    statuses.push(await new Promise((resolve) => {
      const req = client.request({
        host: '${CADDY}', port: spec.plainHttp ? 80 : 443, path: spec.path, method: spec.method ?? 'GET',
        servername: '${SITE_HOST}', rejectUnauthorized: false, agent: false,
        headers: { host: spec.host ?? '${SITE_HOST}', ...spec.headers },
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', (error) => resolve(String(error.code)));
      req.setTimeout(20000, () => req.destroy());
      req.end(spec.body);
    }));
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  console.log(JSON.stringify(statuses));
})();
`;

function send(probes: readonly Omit<Probe, 'name'>[]): readonly (number | string)[] {
  const result = docker([
    ...['run', '--rm', '--network', NETWORK, NODE_IMAGE],
    ...['node', '-e', CLIENT_SCRIPT, JSON.stringify(probes)],
  ]);
  return z.array(z.union([z.number(), z.string()])).parse(JSON.parse(result.stdout || 'null'));
}

const ALLOWED_KEYS = new Set([
  ...['level', 'ts', 'logger', 'msg', 'duration', 'size', 'status'],
  ...['page_type', 'page_path', 'method', 'referrer_host'],
]);

describe.skipIf(!available)(
  'adversarial probes of the access log (M2-25 AC 1)',
  { timeout: CALL_TIMEOUT_MS * 2 },
  () => {
    let siteRoot = '';
    let accessLog = '';
    let ownLog = '';
    let statuses: readonly (number | string)[] = [];

    beforeAll(() => {
      const scratchRoot = join(REPOSITORY_ROOT, '.deploy-local');
      mkdirSync(scratchRoot, { recursive: true });
      siteRoot = mkdtempSync(join(scratchRoot, 'access-log-probe-'));
      const write = (path: string): void => {
        const file = join(siteRoot, 'current', 'client', path);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, 'PAGE');
      };
      for (const path of [
        'index.html',
        '404.html',
        'lookup/index.html',
        'legislators/andre-carson/index.html',
      ]) {
        write(path);
      }
      docker(['network', 'create', NETWORK]);
      const environment = [
        `SITE_ADDRESS=${SITE_HOST}`,
        `WWW_SITE_ADDRESS=www.${SITE_HOST}`,
        'CADDY_TLS=internal',
        'JUST_US_ENVIRONMENT=staging',
        // Nothing listens: the proxy error path (503) is the one that logs.
        'WEB_UPSTREAM=127.0.0.1:1',
        'SITE_DIR=/site',
      ];
      const started = docker([
        ...['run', '-d', '--name', CADDY, '--network', NETWORK],
        ...['-v', `${CADDYFILE}:/etc/caddy/Caddyfile:ro`, '-v', `${siteRoot}:/site:ro`],
        ...environment.flatMap((entry) => ['-e', entry]),
        CADDY_IMAGE,
      ]);
      expect(started.status, started.stderr).toBe(0);
      const ready = Array.from({ length: 40 }).some(() => {
        if (send([{ path: '/' }])[0] === 200) {
          return true;
        }
        spawnSync('sleep', ['1']);
        return false;
      });
      expect(ready, docker(['logs', CADDY]).stderr).toBe(true);
      statuses = send(
        PROBES.map(({ name: _name, ...probe }, index) => {
          const fill = (text: string): string => text.replaceAll('TOKEN', tokenOf(index));
          return {
            ...probe,
            path: fill(probe.path),
            ...(probe.method === undefined ? {} : { method: fill(probe.method) }),
            ...(probe.host === undefined ? {} : { host: fill(probe.host) }),
            ...(probe.headers === undefined
              ? {}
              : {
                  headers: Object.fromEntries(
                    Object.entries(probe.headers).map(([key, value]) => [key, fill(value)]),
                  ),
                }),
          };
        }),
      );
      spawnSync('sleep', ['2']);
      accessLog = docker(['exec', CADDY, 'cat', ACCESS_LOG]).stdout;
      const logs = docker(['logs', CADDY]);
      ownLog = `${logs.stdout}${logs.stderr}`;
    }, CALL_TIMEOUT_MS * 3);

    afterAll(() => {
      docker(['rm', '-f', CADDY]);
      docker(['network', 'rm', NETWORK]);
      if (siteRoot !== '') {
        rmSync(siteRoot, { recursive: true, force: true });
      }
    });

    const linesWith = (text: string, token: string): readonly string[] =>
      text.split('\n').filter((line) => line.toLowerCase().includes(token.toLowerCase()));

    it.each(PROBES.map((probe, index) => [probe.name, index] as const))(
      'access.log never repeats: %s',
      (_name, index) => {
        expect(statuses).toHaveLength(PROBES.length);
        expect(linesWith(accessLog, tokenOf(index))).toEqual([]);
      },
    );

    it.each(PROBES.map((probe, index) => [probe.name, index] as const))(
      "Caddy's own log never repeats: %s",
      (_name, index) => {
        expect(linesWith(ownLog, tokenOf(index))).toEqual([]);
      },
    );

    it('every access-log line holds only allowed keys, and no IP or ZIP', () => {
      const lines = accessLog.split('\n').filter((line) => line !== '');
      expect(lines.length).toBeGreaterThan(20);
      for (const line of lines) {
        const keys = Object.keys(z.record(z.string(), z.unknown()).parse(JSON.parse(line)));
        expect(keys.filter((key) => !ALLOWED_KEYS.has(key))).toEqual([]);
      }
      expect(accessLog).not.toMatch(/(?:\d{1,3}\.){3}\d{1,3}/);
      expect(accessLog).not.toMatch(/46999"|46999\//);
    });

    it('without ACCESS_LOG_FILE, `caddy validate` as root does create the real log (why the override exists)', () => {
      const result = docker([
        ...['run', '--rm', '-v', `${CADDYFILE}:/etc/caddy/Caddyfile:ro`, CADDY_IMAGE, 'sh', '-c'],
        `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1
         stat -c %u ${ACCESS_LOG}`,
      ]);
      expect(result.stdout.trim()).toBe('0');
    });
  },
);
