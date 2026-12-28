/**
 * Who can reach /hooks/postmark (M4-02 §4.4): the committed Caddyfile run for real, with one client
 * container standing in for Postmark (its address is the allowlist) and one for everyone else. What the
 * built web server answers behind it is tested in packages/web/src/lookup-route.integration.test.ts.
 * Skipped when Docker or the pinned images are not available. Throwaway containers and network only.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { REPOSITORY_ROOT, readRepositoryFile } from './deploy-files.js';

const CADDY_IMAGE = 'caddy:2.11.9-alpine';
const NODE_IMAGE = 'node:24.24.0-bookworm-slim';
const SUFFIX = `${process.pid}-${Date.now()}`;
const NETWORK = `just-us-webhook-test-${SUFFIX}`;
const UPSTREAM = `just-us-webhook-upstream-${SUFFIX}`;
const CADDY = `just-us-webhook-caddy-${SUFFIX}`;
const POSTMARK_CLIENT = `just-us-webhook-postmark-${SUFFIX}`;
const OTHER_CLIENT = `just-us-webhook-other-${SUFFIX}`;
const CALL_TIMEOUT_MS = 90_000;
const START_ATTEMPTS = 40;
const WEBHOOK_PATH = '/hooks/postmark';
const AUTHORIZATION = `Basic ${Buffer.from('postmark:synthetic-password').toString('base64')}`;
const BODY = '{"RecordType":"Bounce","Email":"resident@example.invalid"}';

const hasImage = (image: string): boolean =>
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const available = hasImage(CADDY_IMAGE) && hasImage(NODE_IMAGE);

function docker(args: readonly string[]) {
  return spawnSync('docker', [...args], { encoding: 'utf8', timeout: CALL_TIMEOUT_MS });
}

const UPSTREAM_SCRIPT = `
const hits = [];
require('http').createServer((req, res) => {
  if (req.url === '/__hits') { res.end(JSON.stringify(hits)); return; }
  let body = '';
  req.on('data', (part) => { body += part; });
  req.on('end', () => {
    hits.push({ method: req.method, url: req.url, authorization: req.headers.authorization ?? null, body });
    res.end('from-upstream');
  });
}).listen(4321, '0.0.0.0');
`;

const CLIENT_SCRIPT = `
const https = require('https');
const { method, path, headers, body } = JSON.parse(process.argv[1]);
const req = https.request({ host: '${CADDY}', port: 443, path, method, headers, rejectUnauthorized: false, servername: '${CADDY}' }, (res) => {
  let text = '';
  res.on('data', (part) => { text += part; });
  res.on('end', () => console.log(JSON.stringify({ status: res.statusCode, body: text })));
});
req.on('error', () => console.log(JSON.stringify({ status: 0, body: '' })));
req.end(body);
`;

const answerSchema = z.object({ status: z.number(), body: z.string() });
const hitsSchema = z.array(
  z.object({
    method: z.string(),
    url: z.string(),
    authorization: z.string().nullable(),
    body: z.string(),
  }),
);

interface Probe {
  readonly method?: string;
  readonly path?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

function ask(client: string, probe: Probe = {}): z.infer<typeof answerSchema> {
  const method = probe.method ?? 'POST';
  const request = {
    method,
    path: probe.path ?? WEBHOOK_PATH,
    headers: {
      authorization: AUTHORIZATION,
      'content-type': 'application/json',
      ...(method === 'GET' ? {} : { 'content-length': String(Buffer.byteLength(BODY)) }),
      ...probe.headers,
    },
    ...(method === 'GET' ? {} : { body: BODY }),
  };
  const result = docker(['exec', client, 'node', '-e', CLIENT_SCRIPT, JSON.stringify(request)]);
  return answerSchema.parse(JSON.parse(result.stdout));
}

function upstreamHits(): z.infer<typeof hitsSchema> {
  const result = docker([
    'exec',
    UPSTREAM,
    'node',
    '-e',
    "fetch('http://127.0.0.1:4321/__hits').then((r) => r.text()).then(console.log)",
  ]);
  return hitsSchema.parse(JSON.parse(result.stdout));
}

function addressOf(container: string): string {
  const result = docker([
    'inspect',
    '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
    container,
  ]);
  return z.ipv4().parse(result.stdout.trim());
}

it("the committed allowlist is Postmark's four documented addresses, and no env file sets another", () => {
  const caddyfile = readRepositoryFile('deploy/caddy/Caddyfile');
  expect(caddyfile).toContain(
    'remote_ip {$POSTMARK_WEBHOOK_IPS:3.134.147.250 50.31.156.6 50.31.156.77 18.217.206.57}',
  );
  for (const path of ['deploy/inputs.env', 'deploy/env/host.env.example']) {
    expect(readRepositoryFile(path)).not.toContain('POSTMARK_WEBHOOK_IPS');
  }
});

describe.skipIf(!available)(
  'the webhook route in Caddy (M4-02)',
  { timeout: CALL_TIMEOUT_MS * 2 },
  () => {
    let scratch = '';

    beforeAll(() => {
      const scratchRoot = join(REPOSITORY_ROOT, '.deploy-local');
      mkdirSync(scratchRoot, { recursive: true });
      scratch = mkdtempSync(join(scratchRoot, 'caddy-webhook-test-'));
      const client = join(scratch, 'site', 'releases', 'r1', 'client');
      mkdirSync(client, { recursive: true });
      writeFileSync(join(client, 'index.html'), 'HOME');
      writeFileSync(join(client, '404.html'), 'NOT-FOUND-PAGE');
      spawnSync('ln', ['-sfn', 'releases/r1', join(scratch, 'site', 'current')]);
      docker(['network', 'create', NETWORK]);
      const startNode = (name: string, script: string) =>
        docker([
          'run',
          '-d',
          '--name',
          name,
          '--network',
          NETWORK,
          NODE_IMAGE,
          'node',
          '-e',
          script,
        ]);
      startNode(UPSTREAM, UPSTREAM_SCRIPT);
      for (const name of [POSTMARK_CLIENT, OTHER_CLIENT]) {
        startNode(name, 'setInterval(() => undefined, 60_000)');
      }
      const started = docker([
        'run',
        '-d',
        '--name',
        CADDY,
        '--network',
        NETWORK,
        '-v',
        `${join(REPOSITORY_ROOT, 'deploy/caddy/Caddyfile')}:/etc/caddy/Caddyfile:ro`,
        '-v',
        `${join(scratch, 'site')}:/site:ro`,
        ...[
          `SITE_ADDRESS=${CADDY}`,
          'CADDY_TLS=internal',
          'SITE_DIR=/site',
          'JUST_US_ENVIRONMENT=staging',
          `WEB_UPSTREAM=${UPSTREAM}:4321`,
          `POSTMARK_WEBHOOK_IPS=${addressOf(POSTMARK_CLIENT)}`,
        ].flatMap((entry) => ['-e', entry]),
        CADDY_IMAGE,
      ]);
      expect(started.status, started.stderr).toBe(0);
      for (let attempt = 0; attempt < START_ATTEMPTS; attempt += 1) {
        if (ask(OTHER_CLIENT, { method: 'GET', path: '/' }).status === 200) {
          return;
        }
        spawnSync('sleep', ['1']);
      }
      throw new Error(`caddy never answered: ${docker(['logs', CADDY]).stderr}`);
    }, CALL_TIMEOUT_MS * 2);

    afterAll(() => {
      docker(['rm', '-f', CADDY, UPSTREAM, POSTMARK_CLIENT, OTHER_CLIENT]);
      docker(['network', 'rm', NETWORK]);
      if (scratch !== '') {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    it("lets only a POST from Postmark's address through, with its credentials and body", () => {
      const refused = [
        ask(OTHER_CLIENT),
        ask(OTHER_CLIENT, { headers: { 'x-forwarded-for': addressOf(POSTMARK_CLIENT) } }),
        ask(OTHER_CLIENT, { headers: { 'x-real-ip': addressOf(POSTMARK_CLIENT) } }),
        ask(POSTMARK_CLIENT, { method: 'GET' }),
        ask(POSTMARK_CLIENT, { path: '/hooks/other' }),
        ask(OTHER_CLIENT, { path: '/hooks/other' }),
      ];
      expect(refused).toEqual(refused.map(() => ({ status: 404, body: 'NOT-FOUND-PAGE' })));
      expect(upstreamHits()).toEqual([]);

      expect(ask(POSTMARK_CLIENT)).toEqual({ status: 200, body: 'from-upstream' });
      expect(upstreamHits()).toEqual([
        { method: 'POST', url: WEBHOOK_PATH, authorization: AUTHORIZATION, body: BODY },
      ]);
    });

    it('is logged as `other`, without a path, a header, an address or a body', () => {
      ask(POSTMARK_CLIENT);
      const log = docker(['exec', CADDY, 'cat', '/var/log/caddy/access.log']).stdout;
      const last: unknown = JSON.parse(log.trim().split('\n').at(-1) ?? '{}');
      expect(last).toMatchObject({
        page_type: 'other',
        page_path: '',
        method: 'POST',
        status: 200,
      });
      const everything = `${log}${docker(['logs', CADDY]).stderr}`;
      for (const secret of [
        'hooks',
        'resident@',
        AUTHORIZATION,
        addressOf(POSTMARK_CLIENT),
        addressOf(OTHER_CLIENT),
      ]) {
        expect(everything, secret).not.toContain(secret);
      }
    });
  },
);
