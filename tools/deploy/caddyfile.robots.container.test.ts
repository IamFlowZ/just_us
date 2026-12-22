/**
 * M2-24: the staging noindex header must be decided when the Caddyfile is adapted, not when a
 * request is served. On the box `caddy reload` adapts in an ExecReload process that has host.env,
 * while requests are served by the main process, whose environment may never have had it (the
 * header was missing on staging on 2026-12-22). This test reproduces that split: JUST_US_ENVIRONMENT
 * is present only for `caddy adapt`, and Caddy then serves the adapted JSON with a clean environment.
 * Skipped when Docker or the pinned images are unavailable; throwaway containers and network only.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const CADDY_IMAGE = 'caddy:2.11.9-alpine';
const NODE_IMAGE = 'node:24.24.0-bookworm-slim';
const SUFFIX = `robots-${process.pid}-${Date.now()}`;
const NETWORK = `just-us-robots-test-${SUFFIX}`;
const CALL_TIMEOUT_MS = 90_000;
const NOINDEX = 'noindex, nofollow';

const hasImage = (image: string): boolean =>
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const available = hasImage(CADDY_IMAGE) && hasImage(NODE_IMAGE);

function docker(args: readonly string[]) {
  return spawnSync('docker', [...args], { encoding: 'utf8', timeout: CALL_TIMEOUT_MS });
}

/** One Caddy per JUST_US_ENVIRONMENT value given to the adapt step (undefined = not set at all). */
const DEPLOYMENTS = [
  { label: 'staging', environmentValue: 'staging', expectedRobots: NOINDEX },
  { label: 'production', environmentValue: 'production', expectedRobots: undefined },
  { label: 'empty', environmentValue: '', expectedRobots: undefined },
  { label: 'unset', environmentValue: undefined, expectedRobots: undefined },
] as const;

const containerName = (label: string): string => `just-us-robots-caddy-${label}-${SUFFIX}`;

/** An HTML page, a hashed asset and the 404 page: every response type the site serves statically. */
const PROBE_PATHS = ['/', '/_astro/app.abc123.js', '/nope/missing'] as const;

const CLIENT_SCRIPT = `
const https = require('https');
const [host, paths] = [process.argv[1], JSON.parse(process.argv[2])];
(async () => {
  const out = [];
  for (const path of paths) {
    out.push(await new Promise((resolve) => {
      const req = https.request({ host, port: 443, path, rejectUnauthorized: false, servername: host }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, robots: res.headers['x-robots-tag'] ?? null }));
      });
      req.on('error', (e) => resolve({ status: 0, robots: String(e) }));
      req.end();
    }));
  }
  console.log(JSON.stringify(out));
})();
`;

interface RobotsAnswer {
  readonly status: number;
  readonly robots: string | null;
}

function ask(host: string, paths: readonly string[]): readonly RobotsAnswer[] {
  const result = docker([
    'run',
    '--rm',
    '--network',
    NETWORK,
    NODE_IMAGE,
    'node',
    '-e',
    CLIENT_SCRIPT,
    host,
    JSON.stringify(paths),
  ]);
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '[]') as RobotsAnswer[];
}

describe.skipIf(!available)(
  'X-Robots-Tag is fixed at adapt time (M2-24)',
  { timeout: CALL_TIMEOUT_MS * 2 },
  () => {
    let scratch = '';

    /** `caddy adapt` with the host.env values set; returns the adapted JSON config. */
    const adapt = (siteAddress: string, environmentValue: string | undefined): string => {
      const environment = [
        `SITE_ADDRESS=${siteAddress}`,
        'CADDY_TLS=internal',
        'SITE_DIR=/site',
        ...(environmentValue === undefined ? [] : [`JUST_US_ENVIRONMENT=${environmentValue}`]),
      ];
      const adapted = docker([
        'run',
        '--rm',
        '-v',
        `${join(REPOSITORY_ROOT, 'deploy/caddy/Caddyfile')}:/etc/caddy/Caddyfile:ro`,
        ...environment.flatMap((entry) => ['-e', entry]),
        CADDY_IMAGE,
        'caddy',
        'adapt',
        '--config',
        '/etc/caddy/Caddyfile',
        '--adapter',
        'caddyfile',
      ]);
      expect(adapted.status, adapted.stderr).toBe(0);
      return adapted.stdout;
    };

    const waitFor = (name: string): void => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (ask(name, ['/'])[0]?.status === 200) return;
        spawnSync('sleep', ['1']);
      }
      throw new Error(`caddy ${name} never answered: ${docker(['logs', name]).stderr}`);
    };

    beforeAll(() => {
      const scratchRoot = join(REPOSITORY_ROOT, '.deploy-local');
      mkdirSync(scratchRoot, { recursive: true });
      scratch = mkdtempSync(join(scratchRoot, 'caddy-robots-test-'));
      const client = join(scratch, 'site', 'releases', 'r1', 'client');
      mkdirSync(join(client, '_astro'), { recursive: true });
      writeFileSync(join(client, 'index.html'), 'HOME');
      writeFileSync(join(client, '404.html'), 'NOT-FOUND-PAGE');
      writeFileSync(join(client, '_astro', 'app.abc123.js'), 'console.x');
      spawnSync('ln', ['-sfn', 'releases/r1', join(scratch, 'site', 'current')]);
      docker(['network', 'create', NETWORK]);

      for (const deployment of DEPLOYMENTS) {
        const name = containerName(deployment.label);
        const configPath = join(scratch, `adapted-${deployment.label}.json`);
        writeFileSync(configPath, adapt(name, deployment.environmentValue));
        // No -e at all: the serving process never sees JUST_US_ENVIRONMENT, as on the box.
        const started = docker([
          'run',
          '-d',
          '--name',
          name,
          '--network',
          NETWORK,
          '-v',
          `${configPath}:/etc/caddy/adapted.json:ro`,
          '-v',
          `${join(scratch, 'site')}:/site:ro`,
          CADDY_IMAGE,
          'caddy',
          'run',
          '--config',
          '/etc/caddy/adapted.json',
        ]);
        expect(started.status, started.stderr).toBe(0);
      }
      for (const deployment of DEPLOYMENTS) {
        waitFor(containerName(deployment.label));
      }
    });

    afterAll(() => {
      docker(['rm', '-f', ...DEPLOYMENTS.map((deployment) => containerName(deployment.label))]);
      docker(['network', 'rm', NETWORK]);
      if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
    });

    it('the serving process has no JUST_US_ENVIRONMENT (the split the box had)', () => {
      for (const deployment of DEPLOYMENTS) {
        const environ = docker(['exec', containerName(deployment.label), 'cat', '/proc/1/environ']);
        expect(environ.status, environ.stderr).toBe(0);
        expect(environ.stdout).not.toContain('JUST_US_ENVIRONMENT');
      }
    });

    it.each(DEPLOYMENTS)(
      'JUST_US_ENVIRONMENT $label at adapt time: X-Robots-Tag on page, asset and 404 is $expectedRobots',
      (deployment) => {
        const answers = ask(containerName(deployment.label), PROBE_PATHS);
        expect(answers.map((answer) => answer.status)).toEqual([200, 200, 404]);
        for (const answer of answers) {
          expect(answer.robots).toBe(deployment.expectedRobots ?? null);
        }
      },
    );
  },
);
