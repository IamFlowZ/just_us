/**
 * M2-22 tester: adversarial checks of the www -> apex redirect against the committed Caddyfile run
 * for real (caddy:2.11.9-alpine). Skipped when Docker or the pinned images are unavailable.
 * Covers what the implementer's test does not: the query on the address-results route (privacy),
 * security headers on the redirect response, TRACE/TRACK on the www name, open-redirect and
 * header-injection shaped paths, and a deployment with no www name configured.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const CADDY_IMAGE = 'caddy:2.11.9-alpine';
const NODE_IMAGE = 'node:24.24.0-bookworm-slim';
const SUFFIX = `www-${process.pid}-${Date.now()}`;
const NETWORK = `just-us-www-test-${SUFFIX}`;
const UPSTREAM = `just-us-www-upstream-${SUFFIX}`;
const CADDY = `just-us-www-caddy-${SUFFIX}`;
const CADDY_NO_WWW = `just-us-www-caddy-bare-${SUFFIX}`;
const WWW_HOST = `www.${CADDY}`;
const CALL_TIMEOUT_MS = 90_000;

const hasImage = (image: string): boolean =>
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const available = hasImage(CADDY_IMAGE) && hasImage(NODE_IMAGE);

function docker(args: readonly string[]) {
  return spawnSync('docker', [...args], { encoding: 'utf8', timeout: CALL_TIMEOUT_MS });
}

const UPSTREAM_SCRIPT = `
const http = require('http');
let hits = [];
http.createServer((req, res) => {
  if (req.url === '/__hits') { res.end(JSON.stringify(hits)); return; }
  hits.push({ method: req.method, url: req.url });
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('from-upstream');
}).listen(4321, '0.0.0.0');
`;

/** Raw https requests (any method, unnormalised path, any Host). Prints one JSON object. */
const CLIENT_SCRIPT = `
const https = require('https');
const specs = JSON.parse(process.argv[1]);
(async () => {
  const out = [];
  for (const spec of specs) {
    out.push(await new Promise((resolve) => {
      const req = https.request({ host: spec.connect, port: 443, path: spec.path, method: spec.method || 'GET',
        headers: { host: spec.host }, rejectUnauthorized: false, servername: spec.host }, (res) => {
        let body = ''; res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: body.slice(0, 200) }));
      });
      req.on('error', (e) => resolve({ status: 0, headers: {}, body: String(e) }));
      req.end();
    }));
  }
  const hits = await (await fetch('http://${UPSTREAM}:4321/__hits')).json();
  console.log(JSON.stringify({ out, hits }));
})();
`;

interface Probe {
  readonly connect: string;
  readonly host: string;
  readonly path: string;
  readonly method?: string;
}
interface Answer {
  readonly status: number;
  readonly headers: Record<string, string | string[]>;
  readonly body: string;
}
interface Outcome {
  readonly out: readonly Answer[];
  readonly hits: readonly { method: string; url: string }[];
}

function ask(probes: readonly Probe[]): Outcome {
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
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') as Outcome;
}

const www = (path: string, method?: string): Probe => ({
  connect: CADDY,
  host: WWW_HOST,
  path,
  ...(method === undefined ? {} : { method }),
});

describe.skipIf(!available)(
  'www redirect, adversarial (M2-22)',
  { timeout: CALL_TIMEOUT_MS * 2 },
  () => {
    let siteRoot = '';

    const startCaddy = (name: string, environment: readonly string[], alias?: string): void => {
      const started = docker([
        'run',
        '-d',
        '--name',
        name,
        '--network',
        NETWORK,
        ...(alias === undefined ? [] : ['--network-alias', alias]),
        '-v',
        `${join(REPOSITORY_ROOT, 'deploy/caddy/Caddyfile')}:/etc/caddy/Caddyfile:ro`,
        '-v',
        `${siteRoot}:/site:ro`,
        ...environment.flatMap((entry) => ['-e', entry]),
        '-e',
        'CADDY_TLS=internal',
        '-e',
        'JUST_US_ENVIRONMENT=staging',
        '-e',
        `WEB_UPSTREAM=${UPSTREAM}:4321`,
        '-e',
        'SITE_DIR=/site',
        CADDY_IMAGE,
      ]);
      expect(started.status, started.stderr).toBe(0);
    };

    const waitFor = (name: string, host: string): void => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const probe = ask([{ connect: name, host, path: '/' }]);
        if (probe.out?.[0]?.status === 200) return;
        spawnSync('sleep', ['1']);
      }
      throw new Error(`caddy ${name} never answered: ${docker(['logs', name]).stderr}`);
    };

    beforeAll(() => {
      const scratchRoot = join(REPOSITORY_ROOT, '.deploy-local');
      mkdirSync(scratchRoot, { recursive: true });
      siteRoot = mkdtempSync(join(scratchRoot, 'caddy-www-test-'));
      const client = join(siteRoot, 'releases', 'r1', 'client');
      mkdirSync(join(client, 'bills/us/119/hr/1'), { recursive: true });
      writeFileSync(join(client, 'index.html'), 'HOME');
      writeFileSync(join(client, 'bills/us/119/hr/1/index.html'), 'BILL-PAGE');
      spawnSync('ln', ['-sfn', 'releases/r1', join(siteRoot, 'current')]);
      docker(['network', 'create', NETWORK]);
      docker([
        'run',
        '-d',
        '--name',
        UPSTREAM,
        '--network',
        NETWORK,
        NODE_IMAGE,
        'node',
        '-e',
        UPSTREAM_SCRIPT,
      ]);
      startCaddy(CADDY, [`SITE_ADDRESS=${CADDY}`, `WWW_SITE_ADDRESS=${WWW_HOST}`], WWW_HOST);
      // A deployment with no www name (EC2 hostname): WWW_SITE_ADDRESS empty.
      startCaddy(CADDY_NO_WWW, [`SITE_ADDRESS=${CADDY_NO_WWW}`, 'WWW_SITE_ADDRESS=']);
      waitFor(CADDY, CADDY);
      waitFor(CADDY_NO_WWW, CADDY_NO_WWW);
    });

    afterAll(() => {
      docker(['rm', '-f', CADDY, CADDY_NO_WWW, UPSTREAM]);
      docker(['network', 'rm', NETWORK]);
      if (siteRoot !== '') rmSync(siteRoot, { recursive: true, force: true });
    });

    it('drops an address query on /lookup/results: the Location carries no query (privacy)', () => {
      const { out, hits } = ask([
        www('/lookup/results?address=123%20Main%20St%20Indianapolis%20IN'),
        www('/lookup?address=123%20Main%20St'),
      ]);
      for (const answer of out) {
        expect(answer.status).toBe(308);
        expect(String(answer.headers['location'])).not.toMatch(/[?]|address|Main/i);
      }
      expect(String(out[0]?.headers['location'])).toBe(`https://${CADDY}/lookup/results`);
      expect(hits).toEqual([]);
    });

    it('the redirect response keeps the security headers and the staging noindex header', () => {
      const { out } = ask([www('/bills/us/119/hr/1')]);
      const headers = out[0]?.headers ?? {};
      expect(headers['strict-transport-security']).toMatch(/^max-age=/);
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('same-origin');
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(headers['server']).toBeUndefined();
    });

    it('TRACE and TRACK to the www name are 405, not redirected and never proxied', () => {
      const { out, hits } = ask([www('/', 'TRACE'), www('/bills/us/119/hr/1', 'TRACK')]);
      expect(out.map((answer) => answer.status)).toEqual([405, 405]);
      for (const answer of out) {
        expect(answer.headers['referrer-policy']).toBe('same-origin');
      }
      expect(hits).toEqual([]);
    });

    it('a www path shaped like an open redirect or header injection stays on the apex host', () => {
      const { out } = ask([
        www('//evil.example/x'),
        www('/%5Cevil.example/'),
        www('/a%0d%0aSet-Cookie:%20x=1'),
        www('/@evil.example'),
      ]);
      for (const answer of out) {
        expect(answer.status).toBe(308);
        const location = String(answer.headers['location']);
        expect(new URL(location).host).toBe(CADDY);
        expect(answer.headers['set-cookie']).toBeUndefined();
        expect(location).not.toMatch(/[\r\n]/);
      }
    });

    it('a www trailing-slash path reaches the canonical apex page after the redirects, no 5xx', () => {
      const { out, hits } = ask([www('/bills/us/119/hr/1/')]);
      expect(out[0]?.status).toBe(308);
      expect(new URL(String(out[0]?.headers['location'])).host).toBe(CADDY);
      expect(hits).toEqual([]);
    });

    it('the apex is not redirected and www matches case-insensitively', () => {
      const { out } = ask([
        { connect: CADDY, host: CADDY, path: '/' },
        { connect: CADDY, host: WWW_HOST.toUpperCase(), path: '/x' },
      ]);
      expect(out[0]?.status).toBe(200);
      expect(out[1]?.status).toBe(308);
    });

    it('with WWW_SITE_ADDRESS empty the apex works and no www redirect is configured', () => {
      const { out } = ask([
        { connect: CADDY_NO_WWW, host: CADDY_NO_WWW, path: '/bills/us/119/hr/1' },
        { connect: CADDY_NO_WWW, host: `www.${CADDY_NO_WWW}`, path: '/bills/us/119/hr/1' },
      ]);
      expect(out[0]).toMatchObject({ status: 200, body: 'BILL-PAGE' });
      // No certificate or site for the www name: the handshake fails (status 0) or Caddy refuses it.
      expect(out[1]?.status).not.toBe(308);
      expect(out[1]?.status).not.toBe(200);
    });
  },
);
