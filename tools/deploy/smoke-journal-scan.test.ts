/**
 * M2-22 review: just-us-smoke's TRACE privacy check reads the web journal. When journalctl itself
 * fails the journal was never read, so the check must FAIL rather than report the marker absent.
 * just-us-smoke runs against a minimal fake release and a closed local port (every HTTP check fails
 * fast); a stub journalctl on PATH decides what the journal scan sees.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const SMOKE_PATH = join(REPOSITORY_ROOT, 'deploy/bin/just-us-smoke');
/** The discard port: nothing listens, so curl is refused at once. */
const CLOSED_BASE_URL = 'http://127.0.0.1:9';
const SMOKE_TIMEOUT_MS = 60_000;

let scratchRoot = '';
let siteDirectory = '';

function runSmokeWithJournal(stubBody: string): {
  readonly status: number | null;
  readonly stdout: string;
} {
  const stubDirectory = mkdtempSync(join(scratchRoot, 'stub-'));
  const stubPath = join(stubDirectory, 'journalctl');
  writeFileSync(stubPath, `#!/usr/bin/env bash\n${stubBody}\n`);
  chmodSync(stubPath, 0o755);
  const result = spawnSync('bash', [SMOKE_PATH, CLOSED_BASE_URL, siteDirectory], {
    encoding: 'utf8',
    timeout: SMOKE_TIMEOUT_MS,
    env: {
      PATH: `${stubDirectory}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
      TMPDIR: scratchRoot,
      JUST_US_ENVIRONMENT: 'staging',
    },
  });
  return { status: result.status, stdout: result.stdout };
}

beforeAll(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'smoke-journal-'));
  siteDirectory = join(scratchRoot, 'release');
  mkdirSync(join(siteDirectory, 'client'), { recursive: true });
  writeFileSync(join(siteDirectory, 'client', 'index.html'), '<!doctype html>');
});

afterAll(() => {
  if (scratchRoot !== '') {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

describe('just-us-smoke TRACE journal scan (M2-22 review)', { timeout: SMOKE_TIMEOUT_MS }, () => {
  it('reports FAIL, not "marker absent", when journalctl exits 1', () => {
    const result = runSmokeWithJournal('exit 1');
    expect(result.stdout).toContain(
      'FAIL  TRACE journal scan: journalctl failed, so the probe marker could not be checked',
    );
    expect(result.stdout).not.toContain('PASS  TRACE probe marker absent');
    expect(result.status).toBe(1);
  });

  it('reports PASS when journalctl succeeds without the marker', () => {
    const result = runSmokeWithJournal('printf "unrelated line\\n"');
    expect(result.stdout).toContain('PASS  TRACE probe marker absent from the web journal');
  });

  it('reports FAIL when the marker is in the journal', () => {
    const result = runSmokeWithJournal('printf "GET /lookup/results?x=PROBE\\n"');
    expect(result.stdout).toContain('FAIL  TRACE probe marker found in the web journal');
  });
});
