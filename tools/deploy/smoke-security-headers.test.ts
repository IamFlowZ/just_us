/**
 * M2-30: just-us-smoke checks the VALUE of Referrer-Policy. `no-referrer` is present and well-formed
 * but makes browsers send `Origin: null` with the lookup form, which Astro refuses with a 403 when
 * there is no Sec-Fetch-Site. A stub curl on PATH answers every request with one chosen header; the
 * other checks fail here and are not what this file tests.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const SMOKE_PATH = join(REPOSITORY_ROOT, 'deploy/bin/just-us-smoke');
const SMOKE_TIMEOUT_MS = 60_000;

/** Writes STUB_HEADER to the -D file and nothing to the -o file; prints the status, as -w asks. */
const STUB_CURL = `#!/usr/bin/env bash
while [[ $# -gt 0 ]]; do
  case "$1" in
    -D) printf 'HTTP/1.1 200 OK\\r\\n%s\\r\\n\\r\\n' "$STUB_HEADER" >"$2"; shift 2 ;;
    -o) : >"$2"; shift 2 ;;
    *) shift ;;
  esac
done
printf 200
`;

let scratchRoot = '';

function smokeOutput(header: string): string {
  return spawnSync(
    'bash',
    [SMOKE_PATH, 'https://staging.example.org', join(scratchRoot, 'release')],
    {
      encoding: 'utf8',
      timeout: SMOKE_TIMEOUT_MS,
      env: {
        PATH: `${join(scratchRoot, 'stub')}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
        TMPDIR: scratchRoot,
        STUB_HEADER: header,
      },
    },
  ).stdout;
}

beforeAll(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'smoke-referrer-'));
  mkdirSync(join(scratchRoot, 'release', 'client'), { recursive: true });
  writeFileSync(join(scratchRoot, 'release', 'client', 'index.html'), '<!doctype html>');
  mkdirSync(join(scratchRoot, 'stub'));
  writeFileSync(join(scratchRoot, 'stub', 'curl'), STUB_CURL);
  chmodSync(join(scratchRoot, 'stub', 'curl'), 0o755);
});

afterAll(() => {
  if (scratchRoot !== '') {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

describe('just-us-smoke Referrer-Policy check (M2-30)', { timeout: SMOKE_TIMEOUT_MS }, () => {
  it('passes on same-origin', () => {
    expect(smokeOutput('Referrer-Policy: same-origin')).toContain(
      'PASS  header Referrer-Policy same-origin',
    );
  });

  it.each([
    ['no-referrer', 'Referrer-Policy: no-referrer', 'no-referrer'],
    ['a missing header', 'X-Other: 1', ''],
  ])('fails on %s', (_label, header, reported) => {
    const output = smokeOutput(header);
    expect(output).toContain(
      `FAIL  header Referrer-Policy is '${reported}', expected 'same-origin'`,
    );
    expect(output).not.toContain('PASS  header Referrer-Policy');
  });
});
