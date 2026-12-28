/**
 * Tester's cases for just-us-digest (M2-26): the alert cursor and the ISO week name, in the same kind of
 * throwaway container as digest.container.test.ts. No AWS, journal or database.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { isoWeekOf } from '../../packages/ingest/src/operator-digest/digest-window.js';
import { REPOSITORY_ROOT } from './deploy-files.js';

const IMAGE = 'node:24.24.0-bookworm-slim';
const TIMEOUT_MS = 120_000;
const available =
  spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0;
const epoch = (instant: string): number => Date.parse(instant) / 1_000;
const WEEK_START = epoch('2026-12-21T00:00:00Z');
const WEEK_END = epoch('2026-12-28T00:00:00Z');
const MONDAY = epoch('2026-12-28T12:00:00Z');
const PREVIOUS = epoch('2026-12-21T12:00:05Z');

const PRELUDE = String.raw`
mkdir -p /stub /stubbin /tmp/jr/state /tmp/run
cat > /stub/date <<'STUB'
#!/bin/bash
if [ "$*" = "-u +%s" ]; then echo "$STUB_NOW"; else exec /bin/date "$@"; fi
STUB
cat > /stub/aws <<'STUB'
#!/bin/bash
echo "aws $*" >> /tmp/stub.log
case "$1 $2" in "s3api list-objects-v2") echo None;; esac
STUB
cat > /stub/journalctl <<'STUB'
#!/bin/bash
case "$*" in *just-us-alert*) [ "$STUB_ALERTS_FAIL" = 1 ] && exit 1;; esac
exit 0
STUB
printf '#!/bin/bash\n' > /stub/systemctl
printf '#!/bin/bash\n' > /stub/free
cat > /stubbin/just-us-job <<'STUB'
#!/bin/bash
in="$(echo "$2" | cut -d: -f1)"; out="$(echo "$4" | cut -d: -f1)"
echo "window $(cat "$in/window.json")" >> /tmp/stub.log
echo "THE DIGEST" > "$out/digest.txt"
[ -f "$in/alerts.ndjson" ] || exit 4
STUB
chmod +x /stub/* /stubbin/*
printf 'JUST_US_DATABASE=x\nDUMPS_BUCKET=test-bucket\n' > /tmp/host.env
export PATH=/stub:$PATH STUB_NOW=${MONDAY}
export JUST_US_ROOT=/tmp/jr JUST_US_HOST_ENV=/tmp/host.env JUST_US_BIN_DIR=/stubbin JUST_US_RUN_DIR=/tmp/run
digest() {
  : > /tmp/stub.log
  bash /repo/deploy/bin/just-us-digest "$@" 2>&1; echo "code=$?"
  cat /tmp/stub.log
  echo "state=$(cat /tmp/jr/state/operator-digest 2>/dev/null)"
}
`;

function inContainer(body: string): string {
  const result = spawnSync(
    'docker',
    ['run', '--rm', '-i', '-v', `${REPOSITORY_ROOT}:/repo:ro`, IMAGE, 'bash'],
    { encoding: 'utf8', timeout: TIMEOUT_MS, input: `${PRELUDE}\n${body}\nexit 0\n` },
  );
  return `${result.stdout}${result.stderr}`;
}

const windowOf = (output: string): Record<string, number> =>
  JSON.parse(/^window (.*)$/m.exec(output)?.[1] ?? 'null') as Record<string, number>;

describe.skipIf(!available)('just-us-digest under attack', { timeout: TIMEOUT_MS }, () => {
  it('names the object with the same ISO week the text is headed with, 2024 to 2033', () => {
    const first = epoch('2024-01-01T00:00:00Z');
    const mondays = Array.from({ length: 520 }, (_, index) => first + index * 7 * 86_400);
    const output = inContainer(
      `for monday in ${mondays.join(' ')}; do /bin/date -u -d "@$monday" +%G-W%V; done`,
    );
    const expected = mondays.map((monday) =>
      isoWeekOf({
        startAt: new Date(monday * 1_000).toISOString(),
        endAt: '',
        alertsSinceAt: '',
        collectedAt: '',
      }),
    );
    expect(output.trim().split('\n')).toEqual(expected);
  });

  it.each([
    ['2027-01-04T00:00:00Z', '2026-W53'],
    ['2027-01-11T12:00:00Z', '2027-W01'],
    ['2026-03-09T11:00:00Z', '2026-W10'],
    ['2026-11-02T12:00:00Z', '2026-W44'],
  ])('run at %s uploads %s', (now, week) => {
    const output = inContainer(`export STUB_NOW=${epoch(now)}\ndigest`);
    expect(output).toContain(`s3://test-bucket/digests/${week}.txt`);
  });

  it('--dry-run with --force still uploads nothing and keeps the cursor', () => {
    const state = `${WEEK_START} 5 ${PREVIOUS}`;
    const output = inContainer(
      `echo "${state}" > /tmp/jr/state/operator-digest\ndigest --force --dry-run`,
    );
    expect(output).not.toContain('aws s3 cp');
    expect(output).toContain(`state=${state}\n`);
  });

  it.each(['', '1 2', 'a b c', '1 2 3 4', '-1 -1 -1'])(
    'a corrupt state %j reads from the week start and is rewritten',
    (state) => {
      const output = inContainer(`echo "${state}" > /tmp/jr/state/operator-digest\ndigest`);
      expect(windowOf(output)['alertsSinceAt']).toBe(WEEK_START);
      expect(output).toContain(`state=${WEEK_END} ${WEEK_START} ${MONDAY}\n`);
    },
  );

  // DEFECT (minor): the renderer refuses a window whose alertsSinceAt is after collectedAt, the state is
  // then never rewritten, and every later run fails until then (or somebody deletes the file).
  it('a cursor from the future does not stop the digest', () => {
    const output = inContainer(
      `echo "${WEEK_START} ${WEEK_START} ${MONDAY + 30 * 86_400}" > /tmp/jr/state/operator-digest\ndigest`,
    );
    expect(windowOf(output)['alertsSinceAt']).toBeLessThanOrEqual(MONDAY);
  });

  // DEFECT (major, design §5.3 and §4.1): alerts that were never listed are skipped for good.
  it('keeps the alert cursor when the alerts could not be read', () => {
    const output = inContainer(`
      echo "${WEEK_START - 7 * 86_400} 5 ${PREVIOUS}" > /tmp/jr/state/operator-digest
      STUB_ALERTS_FAIL=1 digest
      echo NEXT-WEEK; export STUB_NOW=${MONDAY + 7 * 86_400}; digest`);
    const [, next = ''] = output.split('NEXT-WEEK');
    expect(windowOf(next)['alertsSinceAt']).toBe(PREVIOUS);
  });
});
