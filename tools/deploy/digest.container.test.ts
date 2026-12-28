/**
 * just-us-digest in a throwaway Linux container (M2-26 §8.1): GNU date, install and flock are real; aws,
 * journalctl, systemctl, free and just-us-job are recording stubs, and `date +%s` answers STUB_NOW. Nothing
 * touches AWS, a journal or a database. Skipped (visibly) when Docker or the image is not available.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const IMAGE = 'node:24.24.0-bookworm-slim';
const CONTAINER_TIMEOUT_MS = 120_000;
const available =
  spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0;

const epoch = (instant: string): number => Date.parse(instant) / 1_000;
const WEEK_START = epoch('2026-12-21T00:00:00Z');
const WEEK_END = epoch('2026-12-28T00:00:00Z');
/** Monday 07:00 in Indianapolis. */
const MONDAY = epoch('2026-12-28T12:00:00Z');
const KEY = 'digests/2026-W52.txt';

/** What just-us-job must not mount; JUST_US_RUN_DIR is /tmp/run. */
const REFUSED_MOUNTS = [
  '/:/app/digest/in',
  '/etc:/app/digest/in:ro',
  '/tmp/run:/app/digest/in',
  '/tmp/run/:/app/digest/in',
  '/tmp/run/..:/app/digest/in',
  '/tmp/run/x/../../etc:/app/digest/in',
  '/tmp/run/./x:/app/digest/in',
  '/tmp/run//etc:/app/digest/in',
  '/tmp/runaway/x:/app/digest/in',
  '/tmp/run/x:/app',
  '/tmp/run/x:/app/digest',
  '/tmp/run/x:/app/digest/',
  '/tmp/run/x:/app/digest/..',
  '/tmp/run/x:/app/digest/in/../../src',
  '/tmp/run/x:/',
  '/tmp/run/x:/app/digest/in:rw',
  'relative:/app/digest/in',
];

const PRELUDE = String.raw`
set +e
mkdir -p /stub /stubbin /tmp/jr/state /tmp/run
export STUB_LOG=/tmp/stub.log
: > "$STUB_LOG"
stub() { cat > "$1"; chmod +x "$1"; }
stub /stub/date <<'STUB'
#!/bin/bash
if [ "$*" = "-u +%s" ]; then echo "$STUB_NOW"; else exec /bin/date "$@"; fi
STUB
stub /stub/aws <<'STUB'
#!/bin/bash
echo "aws $*" >> "$STUB_LOG"
case "$1 $2 $*" in
  "s3api list-objects-v2 "*"--prefix digests/"*) [ "$STUB_LIST_FAILS" = 1 ] && exit 254; echo "$STUB_EXISTING";;
  "s3api list-objects-v2 "*) echo null;;
  "s3 cp "*) [ "$STUB_PUT_FAILS" = 1 ] && exit 1; cp "$3" /tmp/uploaded.txt;;
esac
STUB
for name in journalctl systemctl free; do
stub "/stub/$name" <<'STUB'
#!/bin/bash
name="$(basename "$0")"
echo "$name $*" >> "$STUB_LOG"
[ "$STUB_FAILING" = "$name" ] && { echo partial; exit 1; }
echo "$name output"
STUB
done
stub /stubbin/just-us-job <<'STUB'
#!/bin/bash
echo "just-us-job $*" >> "$STUB_LOG"
in="$(echo "$2" | cut -d: -f1)"; out="$(echo "$4" | cut -d: -f1)"
echo "captures $(ls "$in" | tr '\n' ' ')" >> "$STUB_LOG"
echo "window $(cat "$in/window.json")" >> "$STUB_LOG"
echo "modes $(stat -c %a "$in" "$in/window.json" "$in/disk.txt" "$(dirname "$in")" | tr '\n' ' ') out $(stat -c '%u %a' "$out")" >> "$STUB_LOG"
case "$STUB_OUTPUT" in
  none) ;;
  empty) : > "$out/digest.txt";;
  link) ln -s /tmp/host.env "$out/digest.txt";;
  directory) mkdir "$out/digest.txt";;
  big) head -c 65537 /dev/zero | tr '\0' x > "$out/digest.txt";;
  *) echo "THE DIGEST" > "$out/digest.txt";;
esac
exit "$STUB_RENDER_STATUS"
STUB
cat > /tmp/host.env <<'ENV'
JUST_US_DATABASE=justus_production
DUMPS_BUCKET=test-bucket
ENV
export PATH=/stub:$PATH STUB_NOW=${MONDAY} STUB_RENDER_STATUS=0 STUB_EXISTING=None
export JUST_US_ROOT=/tmp/jr JUST_US_HOST_ENV=/tmp/host.env JUST_US_BIN_DIR=/stubbin JUST_US_RUN_DIR=/tmp/run
digest() {
  : > "$STUB_LOG"; rm -f /tmp/uploaded.txt
  bash /repo/deploy/bin/just-us-digest "$@" > /tmp/out 2> /tmp/err; echo "code=$?"
  echo "stdout=$(cat /tmp/out)"; cat /tmp/err "$STUB_LOG"
  echo "uploaded=$(cat /tmp/uploaded.txt 2>/dev/null)"
  echo "state=$(cat /tmp/jr/state/operator-digest 2>/dev/null)"
  echo "left=$(ls /tmp/run | tr '\n' ' ')"
}
`;

function inContainer(body: string): string {
  const result = spawnSync(
    'docker',
    ['run', '--rm', '-i', '-v', `${REPOSITORY_ROOT}:/repo:ro`, IMAGE, 'bash'],
    { encoding: 'utf8', timeout: CONTAINER_TIMEOUT_MS, input: `${PRELUDE}\n${body}\nexit 0\n` },
  );
  return `${result.stdout}${result.stderr}`;
}

describe.skipIf(!available)(
  'just-us-digest in a Linux container',
  { timeout: CONTAINER_TIMEOUT_MS },
  () => {
    it('captures, renders in the jobs container, uploads the ISO week and remembers it', () => {
      const output = inContainer('digest');
      expect(output).toContain('code=0');
      expect(output).toContain('uploaded=THE DIGEST');
      expect(output).toMatch(
        new RegExp(`^aws s3 cp \\S+/out/digest\\.txt s3://test-bucket/${KEY} --sse AES256 `, 'm'),
      );
      expect(output).toMatch(
        /^just-us-job --mount \S+\/in:\/app\/digest\/in:ro --mount \S+\/out:\/app\/digest\/out digest --input \/app\/digest\/in --output \/app\/digest\/out$/m,
      );
      expect(output).toContain(
        'captures alerts.ndjson disk.txt dumps.json failed-units.txt lookups.ndjson memory.txt releases.ndjson synthetic.ndjson window.json',
      );
      expect(output).toContain(
        `window {"startAt":${WEEK_START},"endAt":${WEEK_END},"alertsSinceAt":${WEEK_START},"collectedAt":${MONDAY}}`,
      );
      expect(output).toContain('modes 755 644 644 700  out 1000 700');
      const journal = 'journalctl --no-pager --quiet -o json --all --output-fields=MESSAGE';
      const range = `--since @${WEEK_START} --until @${WEEK_END}`;
      expect(output).toContain(`${journal} ${range} SYSLOG_IDENTIFIER=just-us-web\n`);
      expect(output).toContain(`${journal} ${range} SYSLOG_IDENTIFIER=just-us-synthetic\n`);
      expect(output).toContain(`${journal} ${range} --unit just-us-site-release.service\n`);
      expect(output).toContain(
        `${journal} --since @${WEEK_START} SYSLOG_IDENTIFIER=just-us-alert\n`,
      );
      expect(output).toContain(`state=${WEEK_END} ${WEEK_START} ${MONDAY}\n`);
      // Only the lock: the scratch directory held journal text.
      expect(output).toContain('left=digest.lock \n');
    });

    it.each([
      ['Monday just after midnight UTC', '2026-12-28T00:00:00Z', WEEK_START, '2026-W52'],
      ['Tuesday', '2026-12-29T15:00:00Z', WEEK_START, '2026-W52'],
      ['Sunday, the last second', '2027-01-03T23:59:59Z', WEEK_START, '2026-W52'],
      [
        'a week that starts in the old year',
        '2025-01-06T12:00:00Z',
        epoch('2024-12-30T00:00:00Z'),
        '2025-W01',
      ],
    ])('%s: the last whole week, Monday to Sunday UTC', (_name, now, start, week) => {
      const output = inContainer(`export STUB_NOW=${epoch(now)}\ndigest`);
      expect(output).toContain(`"startAt":${start},"endAt":${start + 7 * 86_400},`);
      expect(output).toContain(`s3://test-bucket/digests/${week}.txt`);
    });

    it('does nothing for a week whose object exists; --force replaces it', () => {
      const output = inContainer(
        `export STUB_EXISTING=${KEY}\ndigest\necho SECOND\ndigest --force`,
      );
      const [first = '', second = ''] = output.split('SECOND');
      expect(first).toContain('code=0');
      expect(first).toContain('--force replaces it');
      expect(first).not.toMatch(/^just-us-job|^aws s3 cp/m);
      expect(second).toContain('uploaded=THE DIGEST');
    });

    it('--dry-run prints the digest, uploads nothing and remembers nothing', () => {
      const output = inContainer(`export STUB_EXISTING=${KEY}\ndigest --dry-run`);
      expect(output).toContain('code=0\nstdout=THE DIGEST\n');
      expect(output).toContain('uploaded=\nstate=\n');
      expect(output).not.toMatch(/^aws s3 cp/m);
    });

    it('reads alerts from where the previous digest stopped, and again for a replaced week', () => {
      const previous = epoch('2026-12-14T12:00:09Z');
      const output = inContainer(`
        echo "${WEEK_START - 7 * 86_400} 5 ${previous}" > /tmp/jr/state/operator-digest
        digest; echo SECOND; export STUB_NOW=${MONDAY + 3_600}; digest --force
        echo THIRD; echo garbage > /tmp/jr/state/operator-digest; digest --force`);
      const [first = '', rest = ''] = output.split('SECOND');
      const [second = '', third = ''] = rest.split('THIRD');
      expect(first).toContain(`"alertsSinceAt":${previous},`);
      expect(second).toContain(`"alertsSinceAt":${previous},`);
      expect(second).toContain(`state=${WEEK_END} ${previous} ${MONDAY + 3_600}\n`);
      expect(third).toContain(`"alertsSinceAt":${WEEK_START},`);
      expect(third).toContain('is unreadable');
    });

    it.each([
      ['next week', `${WEEK_START} 5 ${MONDAY + 86_400}`],
      ['the replaced week', `${WEEK_END} ${MONDAY + 1} ${MONDAY + 2}`],
    ])('a cursor from the future (%s) goes back a week, says so and heals', (_name, state) => {
      const output = inContainer(
        `echo "${state}" > /tmp/jr/state/operator-digest\ndigest --force\necho SECOND\ndigest --force`,
      );
      const [first = '', second = ''] = output.split('SECOND');
      const since = MONDAY - 7 * 86_400;
      expect(first).toContain('code=0');
      expect(first).toContain('is later than now');
      expect(first).toContain(
        `"alertsSinceAt":${since},"collectedAt":${MONDAY},"alertCursorWasReset":true}`,
      );
      expect(first).toContain(`state=${WEEK_END} ${since} ${MONDAY}\n`);
      expect(second).toContain(`"alertsSinceAt":${since},"collectedAt":${MONDAY}}`);
    });

    it.each(['1 1 0', '1 1 0123', `1 1 ${'9'.repeat(30)}`])(
      'a state that would break window.json (%s) reads from the week start',
      (state) => {
        const output = inContainer(`echo "${state}" > /tmp/jr/state/operator-digest\ndigest`);
        expect(output).toContain('code=0');
        expect(output).toContain(`"alertsSinceAt":${WEEK_START},"collectedAt":${MONDAY}}`);
      },
    );

    it('a failed upload fails the unit and is not remembered', () => {
      const output = inContainer('export STUB_PUT_FAILS=1\ndigest');
      expect(output).toContain('code=1');
      expect(output).toContain('state=\n');
      expect(output).toContain('left=digest.lock \n');
    });

    it('a failed listing stops before any work', () => {
      const output = inContainer('export STUB_LIST_FAILS=1\ndigest');
      expect(output).not.toContain('code=0');
      expect(output).not.toMatch(/^just-us-job/m);
    });

    it('an incomplete digest is uploaded, then fails the unit', () => {
      const output = inContainer('export STUB_RENDER_STATUS=4\ndigest');
      expect(output).toContain('code=1');
      expect(output).toContain('missing at least one section');
      expect(output).toContain('uploaded=THE DIGEST');
      expect(output).toContain('just-us-digest --force replaces it');
      // The alerts may not have been listed: the next digest starts where this one did.
      expect(output).toContain(`state=${WEEK_END} ${WEEK_START} ${WEEK_START}\n`);
    });

    it.each([1, 2, 137])('render exit %i: nothing uploaded', (status) => {
      const output = inContainer(`export STUB_RENDER_STATUS=${status}\ndigest`);
      expect(output).toContain('code=1');
      expect(output).toContain('uploaded=\nstate=\n');
    });

    it.each(['none', 'empty', 'link', 'directory', 'big'])(
      'renderer output that is %s is refused',
      (kind) => {
        const output = inContainer(`export STUB_OUTPUT=${kind}\ndigest`);
        expect(output).toContain('code=1');
        expect(output).toContain('nothing uploaded');
        expect(output).not.toMatch(/^aws s3 cp/m);
        expect(output).toContain('left=digest.lock \n');
      },
    );

    it.each([
      ['free', 'memory.txt'],
      ['systemctl', 'failed-units.txt'],
      ['journalctl', 'lookups.ndjson'],
    ])('a failing %s leaves its capture out and the digest still goes up', (name, file) => {
      const output = inContainer(`export STUB_FAILING=${name}\ndigest`);
      expect(output).toContain('code=0');
      expect(output).toContain(`warning: capture ${file} failed`);
      expect(/^captures (.*)$/m.exec(output)?.[1]).not.toContain(file);
      expect(output).toContain('uploaded=THE DIGEST');
    });

    it('refuses unknown options, a second run and a missing bucket', () => {
      expect(inContainer('digest --resend')).toContain('code=2');
      expect(inContainer('exec 8>/tmp/run/digest.lock; flock 8; digest')).toMatch(
        /code=1[\s\S]*another digest is running/,
      );
      expect(inContainer("sed -i '/DUMPS_BUCKET/d' /tmp/host.env; digest")).toMatch(
        /DUMPS_BUCKET must be set/,
      );
    });

    describe('record_synthetic_lookups', () => {
      const record = (
        statuses: string,
        systemdCat = 'cat > /tmp/line; echo "$*" > /tmp/arguments',
      ) =>
        inContainer(`
          printf '#!/bin/bash\\n%s\\n' '${systemdCat}' > /stub/systemd-cat; chmod +x /stub/systemd-cat
          ( . /repo/deploy/bin/just-us-lib.sh; record_synthetic_lookups ${statuses}; echo "after" )
          echo "arguments=$(cat /tmp/arguments 2>/dev/null)"; echo "line=$(cat /tmp/line 2>/dev/null)"`);

      it('writes one line of statuses, leaving out what curl printed twice', () => {
        const output = record("200 000000 $'000\\n000' 429");
        expect(output).toContain('arguments=-t just-us-synthetic\n');
        expect(output).toContain(
          'line={"msg":"synthetic lookups finished","statuses":"200 429"}\n',
        );
      });

      it('writes nothing without a status, and never fails its caller', () => {
        expect(record('000000')).toContain('after\narguments=\nline=\n');
        const refused = record('200', 'exit 1');
        expect(refused).toContain('after\n');
        expect(refused).toContain('warning: could not record our own lookups');
      });
    });

    it('just-us-job mounts only below the run directory, onto /app/digest', () => {
      const output = inContainer(`
        stub /stub/docker <<'STUB'
#!/bin/bash
echo "docker $*" >> "$STUB_LOG"
STUB
        echo ${'a'.repeat(40)} > /tmp/jr/state/image-tag
        job() { bash /repo/deploy/bin/just-us-job "$@" 2>/dev/null; echo "job=$?"; }
        job --mount /tmp/run/digest.aB3/in:/app/digest/in:ro --mount /tmp/run/digest.aB3/out:/app/digest/out digest --input /app/digest/in
        job qa; job --mount /tmp/run/x:/app/digest/in; job --mount
        for refused in ${REFUSED_MOUNTS.join(' ')}; do job --mount "$refused" digest; done
        cat "$STUB_LOG"`);
      expect(output).toContain(
        ' run --rm -T --no-deps -v /tmp/run/digest.aB3/in:/app/digest/in:ro -v /tmp/run/digest.aB3/out:/app/digest/out jobs digest --input /app/digest/in\n',
      );
      expect(output).toContain(' run --rm -T --no-deps jobs qa\n');
      expect(output.match(/^job=\d+$/gm)).toEqual([
        'job=0',
        'job=0',
        ...Array.from({ length: REFUSED_MOUNTS.length + 2 }, () => 'job=2'),
      ]);
      expect(output.match(/ run --rm /g)).toHaveLength(2);
    });
  },
);
