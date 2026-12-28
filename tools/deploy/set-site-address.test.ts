/**
 * M2-22 tester: `just-us-set-site-address` writes SITE_ADDRESS, SITE_ORIGIN and WWW_SITE_ADDRESS into
 * host.env. Runs the real script with `id`, `caddy` and `systemctl` stubbed on PATH (no root, no Caddy,
 * no network). The caddy stub records the WWW_SITE_ADDRESS it was validated with.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const SCRIPT_PATH = join(REPOSITORY_ROOT, 'deploy/bin/just-us-set-site-address');

let scratchRoot = '';
let stubDirectory = '';
let hostEnvPath = '';

const stub = (name: string, body: string): void => {
  const path = join(stubDirectory, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

function run(arguments_: readonly string[]): { status: number | null; stderr: string } {
  const result = spawnSync('bash', [SCRIPT_PATH, ...arguments_], {
    encoding: 'utf8',
    env: {
      PATH: `${stubDirectory}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
      JUST_US_HOST_ENV: hostEnvPath,
      JUST_US_RUN_DIR: join(scratchRoot, 'run'),
      STUB_LOG: join(scratchRoot, 'stub.log'),
    },
  });
  return { status: result.status, stderr: result.stderr };
}

const hostEnvLines = (): string[] => readFileSync(hostEnvPath, 'utf8').trim().split('\n');

beforeAll(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'set-site-address-'));
  stubDirectory = join(scratchRoot, 'bin');
  mkdirSync(stubDirectory, { recursive: true });
  hostEnvPath = join(scratchRoot, 'host.env');
  stub('id', 'echo 0');
  stub('systemctl', 'echo "systemctl $*" >>"$STUB_LOG"');
  stub(
    'caddy',
    'echo "validate WWW=[$WWW_SITE_ADDRESS] SITE=[$SITE_ADDRESS] LOG=[$ACCESS_LOG_FILE]" >>"$STUB_LOG"',
  );
});

afterAll(() => {
  if (scratchRoot !== '') rmSync(scratchRoot, { recursive: true, force: true });
});

describe('just-us-set-site-address (M2-22)', () => {
  it('replaces an existing WWW_SITE_ADDRESS and keeps unrelated keys, with no duplicates', () => {
    writeFileSync(
      hostEnvPath,
      'JUST_US_DATABASE=justus\nSITE_ADDRESS=old.example.org\nSITE_ORIGIN=https://old.example.org\nWWW_SITE_ADDRESS=www.old.example.org\nHSTS_MAX_AGE=86400\n',
    );
    expect(run(['just-us.fyi']).status).toBe(0);
    const lines = hostEnvLines();
    expect(lines.filter((line) => line.startsWith('WWW_SITE_ADDRESS='))).toEqual([
      'WWW_SITE_ADDRESS=www.just-us.fyi',
    ]);
    expect(lines.filter((line) => line.startsWith('SITE_ADDRESS='))).toEqual([
      'SITE_ADDRESS=just-us.fyi',
    ]);
    expect(lines.filter((line) => line.startsWith('SITE_ORIGIN='))).toEqual([
      'SITE_ORIGIN=https://just-us.fyi',
    ]);
    expect(lines).toContain('JUST_US_DATABASE=justus');
    expect(lines).toContain('HSTS_MAX_AGE=86400');
  });

  it('is idempotent: a second identical run leaves host.env byte-identical', () => {
    const before = readFileSync(hostEnvPath, 'utf8');
    expect(run(['just-us.fyi']).status).toBe(0);
    expect(readFileSync(hostEnvPath, 'utf8')).toBe(before);
  });

  it('an EC2 hostname clears WWW_SITE_ADDRESS to empty (the key stays, once)', () => {
    expect(run(['ec2-3-14-15-92.us-east-2.compute.amazonaws.com']).status).toBe(0);
    expect(hostEnvLines().filter((line) => line.startsWith('WWW_SITE_ADDRESS='))).toEqual([
      'WWW_SITE_ADDRESS=',
    ]);
  });

  it('a host.env without the key (an older box) gains it', () => {
    writeFileSync(hostEnvPath, 'JUST_US_DATABASE=justus\nSITE_ADDRESS=a.example.org\n');
    expect(run(['just-us.fyi']).status).toBe(0);
    expect(hostEnvLines()).toContain('WWW_SITE_ADDRESS=www.just-us.fyi');
  });

  it('a subdomain gets an empty WWW_SITE_ADDRESS: no www. record exists for it (M2-22 review)', () => {
    expect(run(['staging.just-us.fyi']).status).toBe(0);
    expect(hostEnvLines()).toContain('WWW_SITE_ADDRESS=');
    expect(hostEnvLines()).not.toContain('WWW_SITE_ADDRESS=www.staging.just-us.fyi');
  });

  it('Caddy is validated with the new WWW_SITE_ADDRESS in scope before host.env is replaced', () => {
    writeFileSync(join(scratchRoot, 'stub.log'), '');
    expect(run(['just-us.fyi']).status).toBe(0);
    expect(readFileSync(join(scratchRoot, 'stub.log'), 'utf8')).toContain(
      'validate WWW=[www.just-us.fyi] SITE=[just-us.fyi]',
    );
  });

  it('caddy validate, run as root, never creates the real access log (M2-25)', () => {
    writeFileSync(join(scratchRoot, 'stub.log'), '');
    expect(run(['just-us.fyi']).status).toBe(0);
    const logFile = /LOG=\[(.*)\]/.exec(readFileSync(join(scratchRoot, 'stub.log'), 'utf8'))?.[1];
    expect(logFile).toMatch(/^\/.+\/access\.log$/);
    expect(logFile).not.toMatch(/^\/var\/log\/caddy/);
    // The scratch directory is gone again.
    expect(existsSync(dirname(logFile ?? '/'))).toBe(false);
  });

  it('a failing validation leaves host.env untouched and leaves no candidate file behind', () => {
    writeFileSync(hostEnvPath, 'JUST_US_DATABASE=justus\nSITE_ADDRESS=keep.example.org\n');
    stub('caddy', 'exit 1');
    try {
      const result = run(['just-us.fyi']);
      expect(result.status).not.toBe(0);
      expect(readFileSync(hostEnvPath, 'utf8')).toBe(
        'JUST_US_DATABASE=justus\nSITE_ADDRESS=keep.example.org\n',
      );
    } finally {
      stub(
        'caddy',
        'echo "validate WWW=[$WWW_SITE_ADDRESS] SITE=[$SITE_ADDRESS] LOG=[$ACCESS_LOG_FILE]" >>"$STUB_LOG"',
      );
    }
    const leftovers = spawnSync('ls', [scratchRoot], { encoding: 'utf8' }).stdout.split('\n');
    expect(leftovers.filter((name) => name.startsWith('host.env.'))).toEqual([]);
  });

  it.each([['Just-Us.fyi'], ['just-us.fyi.'], ['www.'], ['just us.fyi'], ['localhost']])(
    'rejects %s without touching host.env',
    (host) => {
      writeFileSync(hostEnvPath, 'SITE_ADDRESS=keep.example.org\n');
      expect(run([host]).status).not.toBe(0);
      expect(readFileSync(hostEnvPath, 'utf8')).toBe('SITE_ADDRESS=keep.example.org\n');
    },
  );
});
