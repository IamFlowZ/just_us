/**
 * M2-29 tester: the committed Caddyfile with no /etc/mime.types (the Caddy image ships one, so it is
 * removed before Caddy starts), the content types of the icon set, manifest and card images, and
 * what the access log records for asset-looking paths. Skipped when Docker or an image is missing.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const CADDY_IMAGE = 'caddy:2.11.9-alpine';
const NODE_IMAGE = 'node:24.24.0-bookworm-slim';
const CADDY = `just-us-caddy-share-${process.pid}-${Date.now()}`;
const CALL_TIMEOUT_MS = 90_000;
/** Stands in for a visitor's text in a query; it must never reach the log. */
const MARKER = 'query-marker-m2-29';

const available = [CADDY_IMAGE, NODE_IMAGE].every(
  (image) => spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0,
);

const docker = (args: readonly string[]) =>
  spawnSync('docker', [...args], { encoding: 'utf8', timeout: CALL_TIMEOUT_MS });

/** node:https sends the path as written, so `..` reaches Caddy unresolved. */
const CLIENT_SCRIPT = `
const https = require('https');
const paths = JSON.parse(process.argv[1]);
(async () => {
  const out = [];
  for (const path of paths) {
    out.push(await new Promise((resolve) => {
      https.get({ host: 'localhost', port: 443, path, servername: 'localhost', rejectUnauthorized: false }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] ?? null }));
      }).on('error', (error) => resolve({ status: 0, type: String(error) }));
    }));
  }
  console.log(JSON.stringify(out));
})();
`;

interface Answer {
  readonly status: number;
  readonly type: string | null;
}

function ask(paths: readonly string[]): readonly Answer[] {
  const result = docker([
    'run',
    '--rm',
    '--network',
    `container:${CADDY}`,
    NODE_IMAGE,
    'node',
    '-e',
    CLIENT_SCRIPT,
    JSON.stringify(paths),
  ]);
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '[]') as Answer[];
}

describe.skipIf(!available)(
  'Caddyfile share assets without /etc/mime.types (M2-29)',
  { timeout: CALL_TIMEOUT_MS * 2 },
  () => {
    let siteRoot = '';

    beforeAll(() => {
      const scratchRoot = join(REPOSITORY_ROOT, '.deploy-local');
      mkdirSync(scratchRoot, { recursive: true });
      siteRoot = mkdtempSync(join(scratchRoot, 'caddy-share-test-'));
      const client = join(siteRoot, 'current', 'client');
      mkdirSync(join(client, 'share'), { recursive: true });
      mkdirSync(join(client, 'lookup'), { recursive: true });
      for (const path of [
        'index.html',
        '404.html',
        'lookup/index.html',
        'manifest.webmanifest',
        'icon.svg',
        'favicon.ico',
        'apple-touch-icon.png',
        'share/x-v1.png',
      ]) {
        writeFileSync(join(client, path), 'x');
      }
      const started = docker([
        'run',
        '-d',
        '--name',
        CADDY,
        '-v',
        `${join(REPOSITORY_ROOT, 'deploy/caddy/Caddyfile')}:/etc/caddy/Caddyfile:ro`,
        '-v',
        `${siteRoot}:/site:ro`,
        '-e',
        'SITE_ADDRESS=localhost',
        '-e',
        'CADDY_TLS=internal',
        '-e',
        'SITE_DIR=/site',
        '-e',
        'ACCESS_LOG_FILE=/tmp/access.log',
        '--entrypoint',
        'sh',
        CADDY_IMAGE,
        '-c',
        'rm -f /etc/mime.types && exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile',
      ]);
      expect(started.status, started.stderr).toBe(0);
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (ask(['/'])[0]?.status === 200) {
          return;
        }
        spawnSync('sleep', ['1']);
      }
      throw new Error(`caddy never answered: ${docker(['logs', CADDY]).stderr}`);
    });

    afterAll(() => {
      docker(['rm', '-f', CADDY]);
      if (siteRoot !== '') {
        rmSync(siteRoot, { recursive: true, force: true });
      }
    });

    it('types the manifest, the icons and the card images with no mime.types file', () => {
      expect(docker(['exec', CADDY, 'test', '-e', '/etc/mime.types']).status).not.toBe(0);
      expect(
        ask([
          '/manifest.webmanifest',
          '/icon.svg',
          '/apple-touch-icon.png',
          '/share/x-v1.png',
          '/favicon.ico',
        ]),
      ).toEqual([
        { status: 200, type: 'application/manifest+json' },
        { status: 200, type: 'image/svg+xml' },
        { status: 200, type: 'image/png' },
        { status: 200, type: 'image/png' },
        { status: 200, type: expect.stringMatching(/^image\/(x-icon|vnd\.microsoft\.icon)$/) },
      ]);
    });

    it('logs those files as assets, and a path that leaves /share/ as something else', () => {
      const cases = [
        ['/share/x-v1.png', 'asset'],
        ['/icon.svg', 'asset'],
        ['/manifest.webmanifest', 'asset'],
        ['/apple-touch-icon.png', 'asset'],
        [`/share/x-v1.png?address=${MARKER}`, 'asset'],
        [`/share/../lookup?address=${MARKER}`, 'other'],
        [`/share/%2e%2e/lookup?address=${MARKER}`, 'other'],
        [`/share/x-v1.png%3Faddress=${MARKER}`, 'other'],
        [`/share/${MARKER}.png`, 'other'],
        // Not a file of this site (the manifest is manifest.webmanifest).
        ['/site.webmanifest', 'other'],
      ] as const;
      docker(['exec', CADDY, 'sh', '-c', ': > /tmp/access.log']);
      ask(cases.map(([path]) => path));
      spawnSync('sleep', ['1']);
      const log = docker(['exec', CADDY, 'cat', '/tmp/access.log']).stdout;
      const lines = log
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as { page_type?: string });
      expect(lines.map((line) => line.page_type)).toEqual(cases.map(([, type]) => type));
      expect(log).not.toContain(MARKER);
      expect(log).not.toContain('address');
    });
  },
);
