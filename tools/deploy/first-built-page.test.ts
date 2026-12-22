/**
 * Regression test for M2-22: `just-us-smoke` found its first bill page with `find | sort | head -n 1`
 * under pipefail; with 4,009 bill pages sort died of SIGPIPE and the deploy exited 141 before it
 * enabled the timers. `first_built_page` (deploy/bin/just-us-lib.sh) must survive a release far past
 * the pipe buffer, run exactly as the scripts run it: sourced under `bash -euo pipefail`, called in $( ).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const LIBRARY_PATH = join(REPOSITORY_ROOT, 'deploy/bin/just-us-lib.sh');
/** Well past 4,009 (the staging release) and, at ~80 bytes a path, several times the 64 KiB pipe buffer. */
const BILL_PAGE_COUNT = 6_000;
const LEGISLATOR_PAGE_COUNT = 3;
const BILL_DIRECTORY_DIGITS = 4;
const PIPE_BUFFER_BYTES = 64 * 1024;

interface BashResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

let scratchRoot = '';
let clientDirectory = '';
let scriptTemporaryDirectory = '';

/** Sources the lib in strict mode and prints what the $( ) assignment captured, as just-us-smoke does. */
function runFirstBuiltPage(type: string): BashResult {
  const script = '. "$0"; page="$(first_built_page "$1" "$2")"; printf "%s" "$page"';
  const result = spawnSync(
    'bash',
    ['-euo', 'pipefail', '-c', script, LIBRARY_PATH, clientDirectory, type],
    {
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', TMPDIR: scriptTemporaryDirectory },
    },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const billPagePath = (pageNumber: number): string =>
  join(
    clientDirectory,
    'bills',
    String(pageNumber).padStart(BILL_DIRECTORY_DIGITS, '0'),
    'index.html',
  );

beforeAll(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'first-built-page-'));
  clientDirectory = join(scratchRoot, 'release', 'client');
  scriptTemporaryDirectory = join(scratchRoot, 'tmp');
  mkdirSync(scriptTemporaryDirectory, { recursive: true });
  // Descending creation order, so a correct answer cannot come from directory order alone.
  for (let pageNumber = BILL_PAGE_COUNT; pageNumber >= 1; pageNumber -= 1) {
    const pagePath = billPagePath(pageNumber);
    mkdirSync(join(pagePath, '..'), { recursive: true });
    writeFileSync(pagePath, '<!doctype html>');
  }
  // Sorts first but is not an index.html: must be skipped.
  mkdirSync(join(clientDirectory, 'bills', '0000'), { recursive: true });
  writeFileSync(join(clientDirectory, 'bills', '0000', 'other.html'), '<!doctype html>');
  for (let pageNumber = 1; pageNumber <= LEGISLATOR_PAGE_COUNT; pageNumber += 1) {
    const legislatorDirectory = join(clientDirectory, 'legislators', `legislator-${pageNumber}`);
    mkdirSync(legislatorDirectory, { recursive: true });
    writeFileSync(join(legislatorDirectory, 'index.html'), '<!doctype html>');
  }
});

afterAll(() => {
  if (scratchRoot !== '') {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

describe('first_built_page (M2-22)', () => {
  it('the fixture is past the pipe buffer: the old find | sort | head shape fails on it', () => {
    const oldShape = 'find "$0/bills" -name index.html -type f | sort | head -n 1 >/dev/null';
    const listing = spawnSync('find', [join(clientDirectory, 'bills'), '-name', 'index.html'], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    expect(listing.stdout.length).toBeGreaterThan(4 * PIPE_BUFFER_BYTES);
    const result = spawnSync('bash', ['-euo', 'pipefail', '-c', oldShape, clientDirectory]);
    expect(result.status).not.toBe(0);
  });

  it('prints the first sorted bill page and exits 0 with 6,000 pages', () => {
    const result = runFirstBuiltPage('bills');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(billPagePath(1));
  });

  it('prints the first sorted legislator page and exits 0', () => {
    const result = runFirstBuiltPage('legislators');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(join(clientDirectory, 'legislators', 'legislator-1', 'index.html'));
  });

  it('prints nothing and exits 0 when the release has no such directory', () => {
    const result = runFirstBuiltPage('votes');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('leaves no scratch listing behind', () => {
    runFirstBuiltPage('bills');
    expect(readdirSync(scriptTemporaryDirectory)).toEqual([]);
  });
});
