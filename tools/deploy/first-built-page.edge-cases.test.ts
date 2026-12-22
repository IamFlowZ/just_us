/**
 * M2-22 tester: edge cases of `first_built_page` (deploy/bin/just-us-lib.sh) beyond the 6,000-page
 * regression: no index.html at all, spaces in paths, an unreadable directory, a failing mktemp,
 * and scratch-file cleanup when the listing fails. Run as the scripts run it: bash -euo pipefail, $( ).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const LIBRARY_PATH = join(REPOSITORY_ROOT, 'deploy/bin/just-us-lib.sh');
const isRoot = process.getuid?.() === 0;

let scratchRoot = '';
let clientDirectory = '';
let temporaryDirectory = '';
let failingMktempDirectory = '';

function run(type: string, extraPath = '') {
  const script = '. "$0"; page="$(first_built_page "$1" "$2")"; printf "[%s]" "$page"';
  return spawnSync(
    'bash',
    ['-euo', 'pipefail', '-c', script, LIBRARY_PATH, clientDirectory, type],
    {
      encoding: 'utf8',
      env: {
        PATH: `${extraPath}${extraPath === '' ? '' : ':'}${process.env['PATH'] ?? '/usr/bin:/bin'}`,
        TMPDIR: temporaryDirectory,
      },
    },
  );
}

const touch = (relative: string): void => {
  const path = join(clientDirectory, relative);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '<!doctype html>');
};

beforeAll(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'first-built-page-edge-'));
  clientDirectory = join(scratchRoot, 'client');
  temporaryDirectory = join(scratchRoot, 'tmp');
  failingMktempDirectory = join(scratchRoot, 'failing-bin');
  mkdirSync(temporaryDirectory, { recursive: true });
  mkdirSync(failingMktempDirectory, { recursive: true });
  writeFileSync(join(failingMktempDirectory, 'mktemp'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(failingMktempDirectory, 'mktemp'), 0o755);
  mkdirSync(join(clientDirectory, 'empty', 'nested'), { recursive: true });
  writeFileSync(join(clientDirectory, 'empty', 'nested', 'other.html'), 'x');
  touch('spaced/a b/index.html');
  touch('spaced/a b/c d/index.html');
  touch('unreadable/ok/index.html');
});

afterAll(() => {
  chmodSync(join(clientDirectory, 'unreadable', 'ok'), 0o755);
  rmSync(scratchRoot, { recursive: true, force: true });
});

describe('first_built_page edge cases (M2-22)', () => {
  it('a type directory with no index.html prints nothing and exits 0', () => {
    const result = run('empty');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('[]');
    expect(result.stderr).toBe('');
  });

  it('paths with spaces come back whole', () => {
    const result = run('spaced');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`[${join(clientDirectory, 'spaced', 'a b', 'c d', 'index.html')}]`);
  });

  it('a missing client directory prints nothing and exits 0', () => {
    const script = '. "$0"; page="$(first_built_page "$1" bills)"; printf "[%s]" "$page"';
    const result = spawnSync(
      'bash',
      ['-euo', 'pipefail', '-c', script, LIBRARY_PATH, join(scratchRoot, 'no-such-release')],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('[]');
  });

  it.skipIf(isRoot)(
    'an unreadable subdirectory is an error, not a silent empty answer, and the scratch file is removed',
    () => {
      chmodSync(join(clientDirectory, 'unreadable', 'ok'), 0o000);
      try {
        const result = run('unreadable');
        expect(result.status).not.toBe(0);
        expect(result.stderr).toMatch(/Permission denied/);
      } finally {
        chmodSync(join(clientDirectory, 'unreadable', 'ok'), 0o755);
      }
      expect(readdirSync(temporaryDirectory)).toEqual([]);
    },
  );

  it('a failing mktemp fails the call loudly instead of reading a stale or empty listing', () => {
    const result = run('spaced', failingMktempDirectory);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain('index.html');
  });
});
