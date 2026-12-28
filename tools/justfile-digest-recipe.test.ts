/**
 * `just digest [week]` (M2-26 second amendment): the real recipe and script, with `aws` replaced by a
 * recording stub on PATH. No credentials, no network.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPOSITORY_ROOT = fileURLToPath(new URL('..', import.meta.url));
const AWS_STUB = `#!/bin/bash
echo "[$AWS_DEFAULT_REGION] $*" >>"$STUB_LOG"
case "$1 $2" in
  "sts get-caller-identity") echo 000000000000 ;;
  "s3api list-objects-v2") printf '%b\\n' "$STUB_KEYS" ;;
  "s3 cp") case "$3" in *W51*) exit 1 ;; esac; echo "DIGEST $3" ;;
esac
`;

let scratch = '';

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'just-digest-'));
  writeFileSync(join(scratch, 'aws'), AWS_STUB);
  chmodSync(join(scratch, 'aws'), 0o755);
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function digest(
  words: readonly string[],
  environment: Readonly<Record<string, string>> = {},
): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: readonly string[];
} {
  const log = join(scratch, 'calls.log');
  const { DUMPS_BUCKET: _bucket, DEPLOY_BUCKET: _deployBucket, ...inherited } = process.env;
  const result = spawnSync('just', ['digest', ...words], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
    env: {
      ...inherited,
      PATH: `${scratch}:${process.env['PATH'] ?? ''}`,
      STUB_LOG: log,
      STUB_KEYS:
        'digests/2026-W52.txt\\tdigests/2027-W01.txt\\tdigests/notes.txt\\tdigests/2026-W53.txt',
      ...environment,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
  };
}

describe('just digest', () => {
  it('lists the weeks newest first on stderr and prints the newest on stdout', () => {
    const run = digest([]);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain('newest first:\n2027-W01\n2026-W53\n2026-W52\n\n');
    expect(run.stderr).not.toContain('notes');
    expect(run.stdout).toBe('DIGEST s3://just-us-staging-000000000000/digests/2027-W01.txt\n');
    expect(run.calls).toEqual([
      '[us-east-2] sts get-caller-identity --query Account --output text',
      '[us-east-2] s3api list-objects-v2 --bucket just-us-staging-000000000000 --prefix digests/ --query Contents[].Key --output text',
      '[us-east-2] s3 cp s3://just-us-staging-000000000000/digests/2027-W01.txt -',
    ]);
  });

  it('prints the given week from DUMPS_BUCKET, without listing', () => {
    const run = digest(['2026-W52'], { DUMPS_BUCKET: 'other-bucket' });
    expect(run.status).toBe(0);
    expect(run.calls).toEqual(['[us-east-2] s3 cp s3://other-bucket/digests/2026-W52.txt -']);
  });

  it('says what a missing week means', () => {
    const run = digest(['2026-W51']);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('check just-us-digest.service on the box');
  });

  it.each(['None', ''])('says so when nothing is stored (%j)', (keys) => {
    const run = digest([], { STUB_KEYS: keys });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('no digest in s3://');
    expect(run.stdout).toBe('');
  });

  it.each([['2026-52'], ['2026-W54'], ['2026-W00'], ['../dumps/x'], ['2026-W52', 'x'], ['']])(
    'refuses %j before calling AWS',
    (...words) => {
      const run = digest(words);
      expect(run.status).toBe(2);
      expect(run.calls).toEqual([]);
    },
  );
});
