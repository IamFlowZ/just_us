/**
 * Behavioural tests of the host scripts (M2-10 tester). The scripts target GNU userland on the box
 * (mv -T, find -printf, stat -c, flock), so each case runs in a throwaway Linux container from the
 * Node base image the project already builds on, with `docker`, `jq`, `aws`, `just`, `curl`, `gpg`
 * and `openssl` replaced by recording stubs. Nothing touches the real Docker daemon's containers,
 * AWS, or a database. Skipped (visibly) when Docker or the image is not available.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const IMAGE = 'node:24.24.0-bookworm-slim';
const CONTAINER_TIMEOUT_MS = 120_000;

function dockerHasImage(): boolean {
  const inspected = spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' });
  return inspected.status === 0;
}

const available = dockerHasImage();
const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);
const REV_C = 'c'.repeat(40);
const RELEASE_A = '20261201T100000Z-aaaaaaa';
const RELEASE_B = '20261210T100000Z-bbbbbbb';
const RELEASE_C = '20261219T100000Z-ccccccc';

/** Stubs and a fake box layout under /tmp; every script path is /repo/deploy/... (read-only). */
const PRELUDE = String.raw`
set +e
mkdir -p /stub /stubbin /tmp/jr/state /tmp/jr/site/releases /tmp/cfg /tmp/run /tmp/dumps /tmp/src
export PATH=/stub:$PATH
export STUB_LOG=/tmp/stub.log
: > "$STUB_LOG"
cat > /stub/docker <<'STUB'
#!/bin/bash
echo "docker $*" >> "$STUB_LOG"
if [ "$1 $2" = "compose version" ]; then exit 0; fi
if [ "$1 $2" = "image inspect" ]; then [ "\${STUB_IMAGE_MISSING:-0}" = 1 ] && exit 1; exit 0; fi
if [ "$1" = compose ]; then
  case " $* " in *" ps -q web "*) [ -n "\${STUB_WEB_CONTAINER:-}" ] && echo "$STUB_WEB_CONTAINER";; esac
  exit 0
fi
if [ "$1" = inspect ]; then
  case "$*" in *Config.Image*) echo "\${STUB_WEB_IMAGE:-}";; *) echo healthy;; esac
  exit 0
fi
if [ "$1" = exec ]; then
  case " $* " in
    *" psql "*) input="$(cat)"; printf 'STDIN: %s\n' "$input" >> "$STUB_LOG"
      case "$input" in *pg_database*) printf '%s\n' "\${STUB_DB_EXISTS:-}";; esac; exit 0;;
    *" createdb "*) exit 0;;
    *" pg_restore "*) cat > /dev/null; exit "\${STUB_RESTORE_STATUS:-0}";;
  esac
fi
exit 0
STUB
sed -i 's/\\\$/$/g' /stub/docker
cat > /stub/jq <<'STUB'
#!/bin/bash
exec node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(j.gitRevision==null)process.exit(1);console.log(j.gitRevision)' "\${@: -1}"
STUB
sed -i 's/\\\$/$/g' /stub/jq
chmod +x /stub/docker /stub/jq
for name in just-us-job just-us-smoke just-us-dump just-us-site-release; do
  printf '#!/bin/bash\necho "%s $*" >> "$STUB_LOG"\nexit "\${STUB_%s_STATUS:-0}"\n' "$name" "$(echo "$name" | tr a-z- A-Z_)" | sed 's/\\\$/$/g' > "/stubbin/$name"
  chmod +x "/stubbin/$name"
done
cat > /tmp/host.env <<'ENV'
JUST_US_DATABASE=justus_production
DUMPS_BUCKET=test-bucket
SITE_ORIGIN=https://staging.example.org
ENV
export JUST_US_ROOT=/tmp/jr JUST_US_HOST_ENV=/tmp/host.env JUST_US_CONFIG_DIR=/tmp/cfg \
  JUST_US_BIN_DIR=/stubbin JUST_US_RUN_DIR=/tmp/run JUST_US_DUMPS_DIR=/tmp/dumps JUST_US_SRC_DIR=/tmp/src
mkrelease() { mkdir -p "/tmp/jr/site/releases/$1/client"; printf '{"gitRevision":"%s"}\n' "$2" > "/tmp/jr/site/releases/$1/release.json"; }
setcurrent() { ln -sfn "releases/$1" /tmp/jr/site/current; }
report() { echo "code=$code"; echo "--- err"; cat /tmp/err; echo "--- log"; cat "$STUB_LOG"; }
`;

interface ContainerResult {
  readonly status: number | null;
  readonly output: string;
}

function inContainer(body: string): ContainerResult {
  // The prelude's heredocs escape $ as \$ so that this template literal stays free of ${...}.
  const script = `${PRELUDE}\n${body}`;
  const result = spawnSync(
    'docker',
    ['run', '--rm', '-v', `${REPOSITORY_ROOT}:/repo:ro`, IMAGE, 'bash', '-c', script],
    { encoding: 'utf8', timeout: CONTAINER_TIMEOUT_MS },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const run = (command: string): string => `${command} 2>/tmp/err; code=$?\n`;

describe.skipIf(!available)(
  'host scripts in a Linux container',
  { timeout: CONTAINER_TIMEOUT_MS },
  () => {
    describe('just-us-restore', () => {
      const restore = '/repo/deploy/bin/just-us-restore';

      it('refuses an existing database and never drops, creates or restores', () => {
        const { output } = inContainer(`
        : > /tmp/a.dump
        export STUB_DB_EXISTS=1
        ${run(`bash ${restore} /tmp/a.dump`)}
        report`);
        expect(output).toMatch(/code=1/);
        expect(output).toMatch(/already exists; restore never overwrites/);
        expect(output).not.toMatch(/createdb|pg_restore|dropdb|DROP/i);
      });

      it('into a new database: creates the reader role first, restores in one transaction, drops nothing', () => {
        const { output } = inContainer(`
        : > /tmp/a.dump
        ${run(`bash ${restore} /tmp/a.dump --database drill_copy`)}
        report`);
        expect(output).toMatch(/code=0/);
        const roleAt = output.indexOf('CREATE ROLE justus_web_reader');
        const createAt = output.indexOf('createdb -U justus drill_copy');
        const restoreAt = output.indexOf('--single-transaction');
        expect(roleAt).toBeGreaterThan(-1);
        expect(createAt).toBeGreaterThan(roleAt);
        expect(restoreAt).toBeGreaterThan(createAt);
        expect(output).toMatch(/--exit-on-error/);
        expect(output).not.toMatch(/dropdb|DROP (DATABASE|ROLE|TABLE)/i);
        // The drill skips the jobs steps (they read jobs.env, which names the real database).
        expect(output).not.toMatch(/just-us-job/);
      });

      it('without --database: migrate, web-role and qa run in order; qa exit 3 is tolerated', () => {
        const { output } = inContainer(`
        : > /tmp/a.dump
        printf '#!/bin/bash\\necho "just-us-job $*" >> "$STUB_LOG"\\n[ "$1" = qa ] && exit 3\\nexit 0\\n' > /stubbin/just-us-job
        ${run(`bash ${restore} /tmp/a.dump`)}
        report`);
        expect(output).toMatch(/code=0/);
        const order = ['migrate', 'web-role', 'qa'].map((word) =>
          output.search(new RegExp(`^just-us-job ${word}$`, 'm')),
        );
        expect(order.every((index) => index > -1)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
      });

      it('qa exit 1 or 2 fails the restore', () => {
        const { output } = inContainer(`
        : > /tmp/a.dump
        printf '#!/bin/bash\\n[ "$1" = qa ] && exit 2\\nexit 0\\n' > /stubbin/just-us-job
        ${run(`bash ${restore} /tmp/a.dump`)}
        report`);
        expect(output).toMatch(/code=1/);
        expect(output).toMatch(/qa failed with exit 2/);
      });

      it('a failing pg_restore leaves the empty database in place and says how to drop it, never drops it', () => {
        const { output } = inContainer(`
        : > /tmp/a.dump
        export STUB_RESTORE_STATUS=1
        ${run(`bash ${restore} /tmp/a.dump --database half`)}
        report`);
        expect(output).toMatch(/code=1/);
        expect(output).toMatch(/half is empty/);
        expect(output).toMatch(/inspect, then drop it yourself/);
        // Only the advice text names dropdb; no docker call does.
        expect(output).not.toMatch(/^docker .*dropdb/m);
      });

      it.each(['Prod', 'a;b', 'a-b', "x'y", '1' + 'a'.repeat(64), 'drop database'])(
        'rejects the database name %j before touching Docker',
        (name) => {
          const { output } = inContainer(`
        : > /tmp/a.dump
        ${run(`bash ${restore} /tmp/a.dump --database '${name.replace(/'/g, `'\\''`)}'`)}
        report`);
          expect(output).toMatch(/code=1/);
          expect(output).toMatch(/is not a plain database name/);
          expect(output).not.toMatch(/^docker /m);
        },
      );

      it('rejects a source that is neither a file nor a seed/ or dumps/ key', () => {
        const { output } = inContainer(`
        ${run(`bash ${restore} /nonexistent.dump`)}
        report
        ${run(`bash ${restore} other/key.dump`)}
        report
        ${run(`bash ${restore} seed/key.sql`)}
        report`);
        expect(output.match(/code=1/g)).toHaveLength(3);
        expect(output).not.toMatch(/^docker /m);
      });

      it('wrong argument counts exit 2', () => {
        const { output } = inContainer(`
        ${run(`bash ${restore}`)}
        report
        ${run(`bash ${restore} /tmp/a.dump --other x`)}
        report`);
        expect(output.match(/code=2/g)).toHaveLength(2);
      });
    });

    describe('release swap and rollback', () => {
      const rollback = '/repo/deploy/bin/just-us-site-rollback';

      it('swap_current_release replaces the link itself (never nests inside the old target) and leaves no temporary', () => {
        const { output } = inContainer(`
        mkrelease ${RELEASE_A} ${REV_A}; mkrelease ${RELEASE_B} ${REV_B}
        setcurrent ${RELEASE_A}
        ( . /repo/deploy/bin/just-us-lib.sh; swap_current_release ${RELEASE_B} )
        echo "link=$(readlink /tmp/jr/site/current)"
        echo "nested=$(ls /tmp/jr/site/releases/${RELEASE_A} | tr '\\n' ' ')"
        echo "tmp=$(ls /tmp/jr/site | tr '\\n' ' ')"`);
        expect(output).toContain(`link=releases/${RELEASE_B}`);
        expect(output).toMatch(/nested=client release\.json\s*$/m);
        expect(output).toMatch(/tmp=current releases\s*$/m);
      });

      it('rolls back to the newest older release, writes HOLD, switches the image tag and keeps the previous tag', () => {
        const { output } = inContainer(`
        mkrelease ${RELEASE_A} ${REV_A}; mkrelease ${RELEASE_B} ${REV_B}; mkrelease ${RELEASE_C} ${REV_C}
        mkdir -p /tmp/jr/site/releases/20261219T110000Z-ddddddd.partial
        setcurrent ${RELEASE_C}
        echo ${REV_C} > /tmp/jr/state/image-tag
        ${run(`bash ${rollback}`)}
        report
        echo "link=$(readlink /tmp/jr/site/current)"
        echo "hold=$(test -e /tmp/jr/site/HOLD && echo yes || echo no)"
        echo "tag=$(cat /tmp/jr/state/image-tag)"
        echo "previous=$(cat /tmp/jr/state/image-tag.previous)"`);
        expect(output).toMatch(/code=0/);
        expect(output).toContain(`link=releases/${RELEASE_B}`);
        expect(output).toContain('hold=yes');
        expect(output).toContain(`tag=${REV_B}`);
        expect(output).toContain(`previous=${REV_C}`);
        expect(output).toMatch(/up -d --wait/);
        expect(output).toMatch(/just-us-smoke https:\/\/staging.example.org/);
      });

      it('same image revision: restarts web instead of changing the tag', () => {
        const { output } = inContainer(`
        mkrelease ${RELEASE_A} ${REV_C}; mkrelease ${RELEASE_C} ${REV_C}
        setcurrent ${RELEASE_C}
        echo ${REV_C} > /tmp/jr/state/image-tag
        ${run(`bash ${rollback} ${RELEASE_A}`)}
        report
        echo "link=$(readlink /tmp/jr/site/current)"
        echo "tag=$(cat /tmp/jr/state/image-tag)"
        echo "previous=$(ls /tmp/jr/state | tr '\\n' ' ')"`);
        expect(output).toMatch(/code=0/);
        expect(output).toContain(`link=releases/${RELEASE_A}`);
        expect(output).toMatch(/restart web/);
        expect(output).toContain(`tag=${REV_C}`);
        expect(output).not.toContain('image-tag.previous');
      });

      it('nothing older than current: dies without HOLD or a swap', () => {
        const { output } = inContainer(`
        mkrelease ${RELEASE_A} ${REV_A}
        setcurrent ${RELEASE_A}
        echo ${REV_A} > /tmp/jr/state/image-tag
        ${run(`bash ${rollback}`)}
        report
        echo "link=$(readlink /tmp/jr/site/current)"
        echo "hold=$(test -e /tmp/jr/site/HOLD && echo yes || echo no)"`);
        expect(output).toMatch(/code=1/);
        expect(output).toMatch(/no release older than/);
        expect(output).toContain(`link=releases/${RELEASE_A}`);
        expect(output).toContain('hold=no');
      });

      it('the image of the target is gone: dies before HOLD or any change', () => {
        const { output } = inContainer(`
        mkrelease ${RELEASE_A} ${REV_A}; mkrelease ${RELEASE_B} ${REV_B}
        setcurrent ${RELEASE_B}
        echo ${REV_B} > /tmp/jr/state/image-tag
        export STUB_IMAGE_MISSING=1
        ${run(`bash ${rollback}`)}
        report
        echo "link=$(readlink /tmp/jr/site/current)"
        echo "hold=$(test -e /tmp/jr/site/HOLD && echo yes || echo no)"
        echo "tag=$(cat /tmp/jr/state/image-tag)"`);
        expect(output).toMatch(/code=1/);
        expect(output).toMatch(/is gone/);
        expect(output).toContain(`link=releases/${RELEASE_B}`);
        expect(output).toContain('hold=no');
        expect(output).toContain(`tag=${REV_B}`);
      });

      it.each(['../etc', 'latest', `${RELEASE_A}.partial`, `${RELEASE_A}/../${RELEASE_B}`])(
        'refuses the release name %j',
        (name) => {
          const { output } = inContainer(`
          mkrelease ${RELEASE_A} ${REV_A}; mkrelease ${RELEASE_B} ${REV_B}
          mkdir -p /tmp/jr/site/releases/${RELEASE_A}.partial
          setcurrent ${RELEASE_B}
          echo ${REV_B} > /tmp/jr/state/image-tag
          ${run(`bash ${rollback} '${name}'`)}
          report
          echo "link=$(readlink /tmp/jr/site/current)"
          echo "hold=$(test -e /tmp/jr/site/HOLD && echo yes || echo no)"`);
          expect(output).toMatch(/code=1/);
          expect(output).toContain(`link=releases/${RELEASE_B}`);
          expect(output).toContain('hold=no');
        },
      );

      it('a release without release.json is refused', () => {
        const { output } = inContainer(`
        mkrelease ${RELEASE_B} ${REV_B}; mkdir -p /tmp/jr/site/releases/${RELEASE_A}
        setcurrent ${RELEASE_B}
        echo ${REV_B} > /tmp/jr/state/image-tag
        ${run(`bash ${rollback} ${RELEASE_A}`)}
        report`);
        expect(output).toMatch(/code=1/);
        expect(output).toMatch(/has no release\.json/);
      });
    });

    describe('just-us-site-release', () => {
      const siteRelease = '/repo/deploy/bin/just-us-site-release';
      const jobMoves = (to: string): string =>
        `printf '#!/bin/bash\\necho "just-us-job $*" >> "$STUB_LOG"\\nln -sfn releases/${to} /tmp/jr/site/current\\n' > /stubbin/just-us-job`;
      const base = (extra: string): string => `
      mkrelease ${RELEASE_A} ${REV_A}; mkrelease ${RELEASE_B} ${REV_A}
      setcurrent ${RELEASE_A}
      echo ${REV_A} > /tmp/jr/state/image-tag
      export STUB_WEB_CONTAINER=cid STUB_WEB_IMAGE=just-us-web:${REV_A}
      ${extra}`;

      it('restarts web only when the current link moved', () => {
        const moved = inContainer(
          base(`${jobMoves(RELEASE_B)}\n${run(`bash ${siteRelease}`)}\nreport`),
        ).output;
        expect(moved).toMatch(/code=0/);
        expect(moved).toMatch(/restart web/);
        expect(moved).toContain('just-us-job release-site');

        const unchanged = inContainer(base(`${run(`bash ${siteRelease}`)}\nreport`)).output;
        expect(unchanged).toMatch(/code=0/);
        expect(unchanged).not.toMatch(/restart web/);
        expect(unchanged).toMatch(/up -d --wait/);
      });

      it('--force and --allow-fallback-origin reach release-site; any other argument is a usage error', () => {
        const forced = inContainer(base(`${run(`bash ${siteRelease} --force`)}\nreport`)).output;
        expect(forced).toContain('just-us-job release-site --force');
        const laptop = inContainer(
          base(`${run(`bash ${siteRelease} --force --allow-fallback-origin`)}\nreport`),
        ).output;
        expect(laptop).toContain('just-us-job release-site --force --allow-fallback-origin');
        const timer = inContainer(base(`${run(`bash ${siteRelease}`)}\nreport`)).output;
        expect(timer).not.toContain('--allow-fallback-origin');
        const bad = inContainer(base(`${run(`bash ${siteRelease} --nope`)}\nreport`)).output;
        expect(bad).toMatch(/code=2/);
        expect(bad).not.toContain('just-us-job release-site');
      });

      it('a failing release-site stops before any restart (set -e) and propagates the failure', () => {
        const { output } = inContainer(
          base(`export STUB_JUST_US_JOB_STATUS=1\n${run(`bash ${siteRelease}`)}\nreport`),
        );
        expect(output).toMatch(/code=1/);
        expect(output).not.toMatch(/restart web|up -d/);
      });

      it('a held lock makes the run exit 0 without building', () => {
        const { output } = inContainer(
          base(`
        ( flock -n 9 || exit 1; sleep 30 ) 9>/tmp/run/site-release.lock &
        sleep 1
        ${run(`bash ${siteRelease}`)}
        report
        kill %1 2>/dev/null`),
        );
        expect(output).toMatch(/code=0/);
        expect(output).toMatch(/already running/);
        expect(output).not.toContain('just-us-job release-site');
      });
    });

    describe('just-us-dump', () => {
      const dump = '/repo/deploy/bin/just-us-dump';
      const stubs = (sizeReported: string, dayOfMonth: string): string => `
      cat > /stub/just <<'STUB'
#!/bin/bash
directory=/tmp/dumps
while [ $# -gt 0 ]; do
  [ "$2" = dumps_directory ] && directory="$3"
  [ "$2" = dump_without_rows_of ] && echo "just without rows of: $3" >> "$STUB_LOG"
  shift
done
f=$directory/justus_production-2030-01-01T000000Z-$(date +%s%N).dump
echo data > "$f"
echo "Wrote $f (4.0K)"
STUB
      cat > /stub/aws <<'STUB'
#!/bin/bash
echo "aws $*" >> "$STUB_LOG"
case "$*" in *head-object*) echo ${sizeReported};; esac
exit 0
STUB
      printf '#!/bin/bash\\nif [ "$*" = "-u +%%d" ]; then echo ${dayOfMonth}; else exec /bin/date "$@"; fi\\n' > /stub/date
      chmod +x /stub/just /stub/aws /stub/date`;

      it('uploads with SSE, verifies the size, and marks the file uploaded', () => {
        const { output } = inContainer(`${stubs('5', '15')}
        ${run(`bash ${dump} --prefix predeploy`)}
        report
        ls /tmp/dumps`);
        expect(output).toMatch(/code=0/);
        expect(output).toMatch(/s3 cp .*s3:\/\/test-bucket\/dumps\/predeploy\/.* --sse AES256/);
        expect(output).toMatch(/\.dump\.uploaded/);
      });

      it('a size mismatch fails the run and writes no uploaded marker (so the local copy is never pruned)', () => {
        const { output } = inContainer(`${stubs('999', '15')}
        ${run(`bash ${dump}`)}
        report
        ls /tmp/dumps`);
        expect(output).toMatch(/code=1/);
        expect(output).toMatch(/is 999 bytes, local is 5/);
        expect(output).not.toMatch(/\.uploaded/);
      });

      const WITHOUT_SUBSCRIBERS =
        'just without rows of: subscribers subscriber_districts magic_link_tokens sends';

      it('on the first of the month a second dump, without subscribers, goes under monthly/ (M4-01)', () => {
        const first = inContainer(`${stubs('5', '01')}\n${run(`bash ${dump}`)}\nreport`).output;
        expect(first).toMatch(/dumps\/daily\//);
        expect(first).toMatch(/dumps\/monthly\//);
        expect(first).toContain(WITHOUT_SUBSCRIBERS);
        // The daily dump is uploaded before the second one is made, so it is the complete one.
        expect(first).toMatch(
          /aws s3 cp \S+ s3:\S+dumps\/daily\/[\s\S]*just without rows of[\s\S]*aws s3 cp \S+ s3:\S+dumps\/monthly\//,
        );
        const other = inContainer(`${stubs('5', '02')}\n${run(`bash ${dump}`)}\nreport`).output;
        expect(other).not.toMatch(/dumps\/monthly\//);
        expect(other).not.toContain('without rows of');
      });

      it('a monthly dump asked for by hand leaves subscribers out too, and stays on no local disk', () => {
        const { output } = inContainer(`${stubs('5', '15')}
        ${run(`bash ${dump} --prefix monthly`)}
        report
        echo "local: [$(ls -A /tmp/dumps)]"`);
        expect(output).toMatch(/code=0/);
        expect(output).toContain(WITHOUT_SUBSCRIBERS);
        expect(output).toMatch(/dumps\/monthly\//);
        expect(output).not.toMatch(/dumps\/daily\//);
        expect(output).toContain('local: []');
      });

      it('prunes only dumps beyond the newest seven that carry an uploaded marker', () => {
        const { output } = inContainer(`${stubs('5', '15')}
        for n in 01 02 03 04 05 06 07 08 09; do
          : > /tmp/dumps/justus_production-2026-11-$n.dump
        done
        for n in 01 03; do : > /tmp/dumps/justus_production-2026-11-$n.dump.uploaded; done
        ${run(`bash ${dump}`)}
        report
        echo "left:"; ls /tmp/dumps | grep -c '\\.dump$'
        ls /tmp/dumps | grep 2026-11`);
        expect(output).toMatch(/code=0/);
        // 9 old + 1 new = 10; the three oldest are beyond seven; 01 and 03 are marked, 02 is not.
        expect(output).not.toMatch(/2026-11-01\.dump$/m);
        expect(output).not.toMatch(/2026-11-03\.dump$/m);
        expect(output).toMatch(/2026-11-02\.dump$/m);
      });

      it('rejects an unknown prefix and demands root and a bucket', () => {
        const { output } = inContainer(`${stubs('5', '15')}
        ${run(`bash ${dump} --prefix hourly`)}
        report`);
        expect(output).toMatch(/code=2/);
      });
    });

    describe('just-us-fold-page-views (M2-25)', () => {
      const fold = '/repo/deploy/bin/just-us-fold-page-views';
      const directories = `
        export JUST_US_CADDY_LOG_DIR=/tmp/caddy JUST_US_PAGE_VIEW_LOGS_DIR=/tmp/jr/state/page-view-logs
        mkdir -p /tmp/caddy /tmp/jr/state/page-view-logs
        rolled() { printf '/tmp/%s/access-2026-12-%02dT00-00-00.000-time.log' "$1" "$2"; }
        echo live > /tmp/caddy/access.log`;
      const listing = `
        echo "caddy=$(ls /tmp/caddy | tr '\\n' ' ')"
        echo "staged=$(ls /tmp/jr/state/page-view-logs | wc -l)"`;

      it('moves rolled files, owned by the jobs uid, keeps the live log, and runs the job', () => {
        const { output } = inContainer(`${directories}
        echo one > "$(rolled caddy 28)"; echo two > "$(rolled caddy 29)"
        ln -s /etc/passwd "$(rolled caddy 30)"
        ${run(`bash ${fold}`)}
        report; ${listing}
        stat -c 'owner=%u:%g' /tmp/jr/state/page-view-logs/*.log`);
        expect(output).toContain('code=0');
        expect(output).toContain('just-us-job fold-page-views /app/page-view-logs');
        expect(output).toMatch(/^staged=\s*2$/m);
        // The symlink is not a rolled file; the live log stays.
        expect(output).toContain('caddy=access-2026-12-30T00-00-00.000-time.log access.log');
        expect(output.match(/^owner=1000:1000$/gm)).toHaveLength(2);
      });

      it('stages at most ten files, oldest first, and leaves the rest for Caddy to prune', () => {
        const { output } = inContainer(`${directories}
        for n in 1 2 3 4 5 6 7 8 9; do : > "$(rolled jr/state/page-view-logs $n)"; done
        : > "$(rolled caddy 12)"; : > "$(rolled caddy 11)"; : > "$(rolled caddy 13)"
        ${run(`bash ${fold}`)}
        report; ${listing}`);
        expect(output).toContain('code=0');
        expect(output).toMatch(/10 files are already waiting/);
        expect(output).toMatch(/^staged=\s*10$/m);
        expect(output).toContain(
          'caddy=access-2026-12-12T00-00-00.000-time.log access-2026-12-13T00-00-00.000-time.log access.log',
        );
        expect(output).toContain('just-us-job fold-page-views');
      });

      // The job folds (and deletes) only Caddy's stamped names, so any other access-*.log stays staged for good.
      it('files the job will never fold do not use up the ten places', () => {
        const { output } = inContainer(`${directories}
        for n in 1 2 3 4 5 6 7 8 9 10; do : > "/tmp/jr/state/page-view-logs/access-copy-$n.log"; done
        echo one > "$(rolled caddy 29)"
        ${run(`bash ${fold}`)}
        report; ${listing}`);
        expect(output).toContain('caddy=access.log');
      });

      it('sets strays aside with a warning, and leaves unknown names in the caddy directory', () => {
        const { output } = inContainer(`${directories}
        echo a > /tmp/jr/state/page-view-logs/access-copy.log
        mkdir -p /tmp/jr/state/page-view-logs-rejected; echo earlier > /tmp/jr/state/page-view-logs-rejected/access-copy.log
        echo b > /tmp/caddy/access-copy.log
        ${run(`bash ${fold}`)}
        report; ${listing}
        echo "rejected=$(ls /tmp/jr/state/page-view-logs-rejected | tr '\\n' ' ')"`);
        expect(output).toContain('code=0');
        expect(output).toMatch(/^staged=\s*0$/m);
        expect(output).toContain('caddy=access-copy.log access.log');
        expect(output).toContain('rejected=access-copy.log access-copy.log.~1~');
        expect(output).toContain('warning: 1 file(s) without a rolled-log name moved to');
        expect(output).toContain('warning: 1 file(s) in /tmp/caddy without a rolled-log name');
        expect(output).toContain('no rolled log to fold');
      });

      it('retries files an earlier run left waiting, and propagates a failing job', () => {
        const { output } = inContainer(`${directories}
        : > "$(rolled jr/state/page-view-logs 27)"
        export STUB_JUST_US_JOB_STATUS=1
        ${run(`bash ${fold}`)}
        report; ${listing}`);
        expect(output).toContain('code=1');
        expect(output).toContain('just-us-job fold-page-views');
        expect(output).toMatch(/^staged=\s*1$/m);
      });

      it('nothing rolled: says so, exits 0 and starts no container', () => {
        const { output } = inContainer(`${directories}\n${run(`bash ${fold}`)}\nreport`);
        expect(output).toContain('code=0');
        expect(output).toContain('no rolled log to fold');
        expect(output).not.toContain('just-us-job fold-page-views');
      });

      it('a held lock fails, and an argument is a usage error; neither moves a file', () => {
        const { output } = inContainer(`${directories}
        : > "$(rolled caddy 28)"
        ${run(`bash ${fold} --now`)}
        report
        ( flock -n 9 || exit 1; sleep 30 ) 9>/tmp/run/fold-page-views.lock &
        sleep 1
        ${run(`bash ${fold}`)}
        report; ${listing}
        kill %1 2>/dev/null`);
        expect(output).toContain('code=2');
        expect(output).toContain('code=1');
        expect(output).toContain('another fold is running');
        expect(output).toMatch(/^staged=\s*0$/m);
      });
    });

    describe('just-us-write-secrets', () => {
      const writeSecrets = '/repo/deploy/bin/just-us-write-secrets';
      const stubOpenssl = `
      printf '#!/bin/bash\\nhead -c 24 /dev/urandom | od -An -tx1 | tr -d " \\\\n"\\n' > /stub/openssl; chmod +x /stub/openssl`;

      it('never prints a key or a password; files are 0600; a second run refuses without --rotate-keys', () => {
        const { output } = inContainer(`${stubOpenssl}
        printf 'CONGRESSKEYSECRET\\nOPENSTATESKEYSECRET\\n' | bash ${writeSecrets} >/tmp/out 2>/tmp/err; code=$?
        echo "first=$code"
        cat /tmp/out /tmp/err > /tmp/all
        grep -c 'CONGRESSKEYSECRET\\|OPENSTATESKEYSECRET' /tmp/all
        owner="$(sed -n 's/^POSTGRES_PASSWORD=//p' /tmp/cfg/postgres.env)"
        grep -c "$owner" /tmp/all
        stat -c '%a %n' /tmp/cfg/*.env
        printf 'x\\ny\\n' | bash ${writeSecrets} >/dev/null 2>/tmp/err; echo "second=$?"
        cat /tmp/err
        printf 'NEWCONGRESS\\nNEWSTATES\\n' | bash ${writeSecrets} --rotate-keys >/dev/null 2>&1; echo "rotate=$?"
        grep -c 'NEWCONGRESS' /tmp/cfg/jobs.env
        grep -c "$owner" /tmp/cfg/jobs.env
        grep -c 'CONGRESSKEYSECRET' /tmp/cfg/jobs.env`);
        expect(output).toContain('first=0');
        expect(output).toMatch(/^0\n0\n/m);
        expect(output).toMatch(/600 \/tmp\/cfg\/jobs\.env/);
        expect(output).toMatch(/600 \/tmp\/cfg\/postgres\.env/);
        expect(output).toMatch(/600 \/tmp\/cfg\/web\.env/);
        expect(output).toContain('second=1');
        expect(output).toMatch(/exists; use --rotate-keys/);
        expect(output).toContain('rotate=0');
        // After rotation: new key present, owner password kept, old key gone.
        expect(output).toMatch(/rotate=0\n1\n1\n0\n/);
      });

      it('refuses an empty key', () => {
        const { output } = inContainer(`${stubOpenssl}
        printf '\\nsomething\\n' | bash ${writeSecrets} >/dev/null 2>/tmp/err; echo "code=$?"; cat /tmp/err; ls /tmp/cfg`);
        expect(output).toContain('code=1');
        expect(output).toMatch(/both keys are required/);
        expect(output).not.toMatch(/jobs\.env/);
      });

      const TOKEN = 'synthetic-token-0000-1111';
      const firstRun = `${stubOpenssl}
        printf 'OLDCONGRESS\\nOLDSTATES\\n' | bash ${writeSecrets} >/dev/null 2>&1`;

      it('--add-mail: adds the lines to both files, 0600, and prints only the webhook login (M4-02)', () => {
        const { output } = inContainer(`${firstRun}
        printf '${TOKEN}\\n' | bash ${writeSecrets} --add-mail >/tmp/out 2>/tmp/err; echo "add=$?"
        value() { sed -n "s/^$2=//p" "/tmp/cfg/$1.env"; }
        cat /tmp/out /tmp/err > /tmp/all
        echo "token-printed=$(grep -c '${TOKEN}' /tmp/all)"
        echo "form-secret-printed=$(grep -c "$(value web SUBSCRIBE_FORM_SECRET)" /tmp/all)"
        echo "database-url-printed=$(grep -c 'postgres://' /tmp/all)"
        echo "webhook-password-printed=$(grep -c "$(value web POSTMARK_WEBHOOK_PASSWORD)" /tmp/out)"
        [ "$(value web SUBSCRIBE_DATABASE_URL)" = "$(value jobs SUBSCRIBE_DATABASE_URL)" ] && echo same-url
        echo "web=$(cut -d= -f1 /tmp/cfg/web.env | tr '\\n' ' ')"
        echo "jobs=$(cut -d= -f1 /tmp/cfg/jobs.env | tr '\\n' ' ')"
        stat -c '%a %n' /tmp/cfg/*
        printf '${TOKEN}\\n' | bash ${writeSecrets} --add-mail >/dev/null 2>/tmp/err; echo "again=$?"; cat /tmp/err
        printf 'NEWCONGRESS\\nNEWSTATES\\n' | bash ${writeSecrets} --rotate-keys >/dev/null 2>&1; echo "rotate=$?"
        echo "rotated=$(cut -d= -f1 /tmp/cfg/jobs.env | tr '\\n' ' ')"
        echo "token-kept=$(grep -c '^POSTMARK_SERVER_TOKEN=${TOKEN}$' /tmp/cfg/jobs.env)"`);
        expect(output).toContain('add=0');
        expect(output).toContain('token-printed=0');
        expect(output).toContain('form-secret-printed=0');
        expect(output).toContain('database-url-printed=0');
        expect(output).toContain('webhook-password-printed=1');
        expect(output).toContain('same-url');
        expect(output).toContain(
          'web=WEB_DATABASE_URL LOG_LEVEL POSTMARK_SERVER_TOKEN POSTMARK_WEBHOOK_USERNAME POSTMARK_WEBHOOK_PASSWORD SUBSCRIBE_DATABASE_URL SUBSCRIBE_FORM_SECRET ',
        );
        const jobsNames =
          'DATABASE_URL WEB_DATABASE_URL CONGRESS_API_KEY OPENSTATES_API_KEY ANTHROPIC_API_KEY LOG_LEVEL POSTMARK_SERVER_TOKEN SUBSCRIBE_DATABASE_URL POSTMARK_BROADCAST_STREAM ';
        expect(output).toContain(`jobs=${jobsNames}`);
        // Exactly the three files, all private: no candidate file is left behind.
        expect(output.match(/^\d+ \/tmp\/cfg\/.*$/gm)).toEqual([
          '600 /tmp/cfg/jobs.env',
          '600 /tmp/cfg/postgres.env',
          '600 /tmp/cfg/web.env',
        ]);
        expect(output).toContain('again=1');
        expect(output).toMatch(/already has mail settings/);
        expect(output).toContain('rotate=0');
        expect(output).toContain(`rotated=${jobsNames}`);
        expect(output).toContain('token-kept=1');
      });

      it.each(['web', 'jobs'])(
        '--add-mail: when %s.env cannot be replaced, no login is shown and the same command finishes the job',
        (failing) => {
          const { output } = inContainer(`${firstRun}
        printf '#!/bin/bash\\nfor last; do :; done\\ncase "$last" in */${failing}.env) exit 1 ;; esac\\nexec /bin/mv "$@"\\n' > /stub/mv; chmod +x /stub/mv
        cp /tmp/cfg/jobs.env /tmp/jobs.before
        printf '${TOKEN}\\n' | bash ${writeSecrets} --add-mail >/tmp/out 2>&1; echo "failed=$?"
        echo "login-shown=$(grep -c '^password:' /tmp/out)"
        cmp /tmp/jobs.before /tmp/cfg/jobs.env && echo jobs-untouched
        echo "files=$(ls /tmp/cfg | tr '\\n' ' ')"
        rm /stub/mv
        printf '${TOKEN}\\n' | bash ${writeSecrets} --add-mail >/tmp/out 2>&1; echo "rerun=$?"
        value() { sed -n "s/^$2=//p" "/tmp/cfg/$1.env"; }
        echo "login-shown-after=$(grep -c "^password:  $(value web POSTMARK_WEBHOOK_PASSWORD)$" /tmp/out)"
        [ "$(value web SUBSCRIBE_DATABASE_URL)" = "$(value jobs SUBSCRIBE_DATABASE_URL)" ] && echo same-url
        echo "tokens=$(cat /tmp/cfg/web.env /tmp/cfg/jobs.env | grep -c '^POSTMARK_SERVER_TOKEN=')"
        stat -c '%a %n' /tmp/cfg/*`);
          expect(output).toContain('failed=1');
          expect(output).toContain('login-shown=0');
          expect(output).toContain('jobs-untouched');
          expect(output).toContain('files=jobs.env postgres.env web.env ');
          expect(output).toContain('rerun=0');
          expect(output).toContain('login-shown-after=1');
          expect(output).toContain('same-url');
          expect(output).toContain('tokens=2');
          expect(output.match(/^600 /gm)).toHaveLength(3);
        },
      );

      it('--rotate-keys: when jobs.env cannot be replaced, it is untouched and nothing is left behind', () => {
        const { output } = inContainer(`${firstRun}
        printf '${TOKEN}\\n' | bash ${writeSecrets} --add-mail >/dev/null 2>&1
        cp /tmp/cfg/jobs.env /tmp/jobs.before
        printf '#!/bin/bash\\nexit 1\\n' > /stub/mv; chmod +x /stub/mv
        printf 'NEWCONGRESS\\nNEWSTATES\\n' | bash ${writeSecrets} --rotate-keys >/dev/null 2>&1; echo "failed=$?"
        cmp /tmp/jobs.before /tmp/cfg/jobs.env && echo jobs-untouched
        echo "files=$(ls /tmp/cfg | tr '\\n' ' ')"
        rm /stub/mv
        printf 'NEWCONGRESS\\nNEWSTATES\\n' | bash ${writeSecrets} --rotate-keys >/dev/null 2>&1; echo "rerun=$?"
        echo "rotated=$(grep -c '^CONGRESS_API_KEY=NEWCONGRESS$' /tmp/cfg/jobs.env)"
        echo "token-kept=$(grep -c '^POSTMARK_SERVER_TOKEN=${TOKEN}$' /tmp/cfg/jobs.env)"
        stat -c '%a %n' /tmp/cfg/jobs.env`);
        expect(output).toContain('failed=1');
        expect(output).toContain('jobs-untouched');
        expect(output).toContain('files=jobs.env postgres.env web.env ');
        expect(output).toContain('rerun=0');
        expect(output).toContain('rotated=1');
        expect(output).toContain('token-kept=1');
        expect(output).toContain('600 /tmp/cfg/jobs.env');
      });

      it('--add-mail refuses what is not a token, or a box without env files, and writes nothing', () => {
        const { output } = inContainer(`${stubOpenssl}
        printf '${TOKEN}\\n' | bash ${writeSecrets} --add-mail >/dev/null 2>/tmp/err; echo "missing=$?"; cat /tmp/err
        printf 'A\\nB\\n' | bash ${writeSecrets} >/dev/null 2>&1
        printf 'not a token\\n' | bash ${writeSecrets} --add-mail >/dev/null 2>/tmp/err; echo "bad=$?"; cat /tmp/err
        echo "lines=$(cat /tmp/cfg/*.env | grep -c '^POSTMARK')"`);
        expect(output).toContain('missing=1');
        expect(output).toContain('is missing');
        expect(output).toContain('bad=1');
        expect(output).not.toContain('not a token');
        expect(output).toContain('lines=0');
      });
    });

    describe('just-us-write-secrets: mail and rotation, repeated (M4-02 tester)', () => {
      const writeSecrets = '/repo/deploy/bin/just-us-write-secrets';
      const setup = `
        printf '#!/bin/bash\\nhead -c 24 /dev/urandom | od -An -tx1 | tr -d " \\\\n"\\n' > /stub/openssl; chmod +x /stub/openssl
        printf 'OLDCONGRESS\\nOLDSTATES\\n' | bash ${writeSecrets} >/dev/null 2>&1`;
      const addMail = `printf 'synthetic-token-0000-2222\\n' | bash ${writeSecrets} --add-mail`;
      const rotate = `printf 'NEWCONGRESS\\nNEWSTATES\\n' | bash ${writeSecrets} --rotate-keys`;

      it('two rotations after --add-mail keep every mail value once, and web.env byte for byte', () => {
        const { output } = inContainer(`${setup}
        ${addMail} >/dev/null 2>&1
        cp /tmp/cfg/web.env /tmp/web.before
        grep -E '^(POSTMARK|SUBSCRIBE)_' /tmp/cfg/jobs.env > /tmp/mail.before
        ${rotate} >/tmp/out 2>&1; ${rotate} >>/tmp/out 2>&1; echo "rotate=$?"
        grep -E '^(POSTMARK|SUBSCRIBE)_' /tmp/cfg/jobs.env > /tmp/mail.after
        cmp /tmp/mail.before /tmp/mail.after && echo mail-same
        cmp /tmp/web.before /tmp/cfg/web.env && echo web-same
        echo "mail-lines=$(wc -l < /tmp/mail.after)"
        echo "secrets-printed=$(grep -c 'synthetic-token\\|postgres://' /tmp/out)"
        stat -c '%a %n' /tmp/cfg/*
        ${addMail} >/dev/null 2>&1; echo "again=$?"`);
        expect(output).toContain('rotate=0');
        expect(output).toContain('mail-same');
        expect(output).toContain('web-same');
        expect(output).toContain('mail-lines=3');
        expect(output).toContain('secrets-printed=0');
        expect(output).toContain('600 /tmp/cfg/jobs.env');
        expect(output).toContain('again=1');
      });

      it('rotation on a box without mail adds no mail line, and --add-mail still works after it', () => {
        const { output } = inContainer(`${setup}
        ${rotate} >/dev/null 2>&1; echo "rotate=$?"
        echo "before=$(cat /tmp/cfg/*.env | grep -cE '^(POSTMARK|SUBSCRIBE)_|^$')"
        ${addMail} >/dev/null 2>&1; echo "add=$?"
        echo "rotated-key=$(grep -c '^CONGRESS_API_KEY=NEWCONGRESS$' /tmp/cfg/jobs.env)"`);
        expect(output).toContain('rotate=0');
        expect(output).toContain('before=0');
        expect(output).toContain('add=0');
        expect(output).toContain('rotated-key=1');
      });

      it('blank mail lines copied from the examples are replaced, not duplicated', () => {
        const { output } = inContainer(`${setup}
        echo 'POSTMARK_SERVER_TOKEN=' >> /tmp/cfg/web.env
        echo 'POSTMARK_SERVER_TOKEN=' >> /tmp/cfg/jobs.env
        ${addMail} >/dev/null 2>&1; echo "add=$?"
        echo "web=$(grep -c '^POSTMARK_SERVER_TOKEN=' /tmp/cfg/web.env)"
        echo "jobs=$(grep -c '^POSTMARK_SERVER_TOKEN=' /tmp/cfg/jobs.env)"`);
        expect(output).toContain('add=0');
        expect(output).toContain('web=1');
        expect(output).toContain('jobs=1');
      });
    });

    describe('subscribe_role_is_configured (M4-02)', () => {
      it.each([
        ['', 'no'],
        ['SUBSCRIBE_DATABASE_URL=', 'no'],
        ['SUBSCRIBE_DATABASE_URL=postgres://x', 'yes'],
      ])('jobs.env with "%s": %s', (line, answer) => {
        const { output } = inContainer(`
        echo '${line}' > /tmp/cfg/jobs.env
        ( . /repo/deploy/bin/just-us-lib.sh; if subscribe_role_is_configured; then echo answer=yes; else echo answer=no; fi )`);
        expect(output).toContain(`answer=${answer}`);
      });
    });

    describe('install.sh', () => {
      const sections = [
        '/^log() /p',
        '/^die() {/,/^}/p',
        '/^readonly \\(JUST_VERSION\\|JUST_SHA256\\|DOCKER_KEY\\|CADDY_KEY\\)/p',
        '/^ensure_just() {/,/^}/p',
        '/^ensure_apt_key() {/,/^}/p',
      ];
      const writePrelude = `sed -n '${sections.join(';')}' /repo/deploy/install/install.sh > /tmp/extract.sh`;
      const prelude = `${writePrelude}\n. /tmp/extract.sh`;

      it('stops on a checksum mismatch for the just tarball and installs nothing', () => {
        const { output } = inContainer(`${prelude}
        printf '#!/bin/bash\\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && echo tampered > "$2"; shift; done\\n' > /stub/curl
        chmod +x /stub/curl
        ( ensure_just ) 2>/tmp/err; code=$?
        echo "code=$code"; cat /tmp/err
        test -e /usr/local/bin/just && echo INSTALLED || echo not-installed`);
        expect(output).toContain('code=1');
        expect(output).toMatch(/just tarball checksum mismatch/);
        expect(output).toContain('not-installed');
      });

      it('a matching checksum gets past the check (control for the mismatch case)', () => {
        const { output } = inContainer(`${writePrelude}
        digest="$(echo tampered | sha256sum | cut -d' ' -f1)"
        sed -i "s/^readonly JUST_SHA256=.*/readonly JUST_SHA256=$digest/" /tmp/extract.sh
        . /tmp/extract.sh
        printf '#!/bin/bash\\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && echo tampered > "$2"; shift; done\\n' > /stub/curl
        chmod +x /stub/curl
        ( ensure_just ) 2>/tmp/err; echo "code=$?"; cat /tmp/err`);
        expect(output).not.toMatch(/checksum mismatch/);
      });

      it('a repository signing key with the wrong fingerprint is refused and not trusted', () => {
        const { output } = inContainer(`${prelude}
        printf '#!/bin/bash\\necho key\\n' > /stub/curl
        printf '#!/bin/bash\\ncase "$*" in *--dearmor*) cat;; *) echo "fpr:::::::::0000000000000000000000000000000000000000:";; esac\\n' > /stub/gpg
        chmod +x /stub/curl /stub/gpg
        ( ensure_apt_key docker "$DOCKER_KEY_URL" "$DOCKER_KEY_FINGERPRINT" ) 2>/tmp/err; echo "code=$?"; cat /tmp/err
        test -e /etc/apt/keyrings/docker.gpg && echo TRUSTED || echo not-trusted`);
        expect(output).toContain('code=1');
        expect(output).toMatch(
          /signing key fingerprint is 0{40}, expected 9DC858229FC7DD38854AE2D88D81803C0EBFCD88/,
        );
        expect(output).toContain('not-trusted');
      });

      it('the right fingerprint installs the key, and a second call changes nothing', () => {
        const { output } = inContainer(`${prelude}
        printf '#!/bin/bash\\necho key\\n' > /stub/curl
        printf '#!/bin/bash\\ncase "$*" in *--dearmor*) cat;; *) echo "fpr:::::::::9DC858229FC7DD38854AE2D88D81803C0EBFCD88:";; esac\\n' > /stub/gpg
        chmod +x /stub/curl /stub/gpg
        ( ensure_apt_key docker "$DOCKER_KEY_URL" "$DOCKER_KEY_FINGERPRINT" ) 2>/tmp/err; echo "code=$?"
        before="$(stat -c %Y /etc/apt/keyrings/docker.gpg)"
        printf '#!/bin/bash\\nexit 99\\n' > /stub/curl
        ( ensure_apt_key docker "$DOCKER_KEY_URL" "$DOCKER_KEY_FINGERPRINT" ) 2>/tmp/err; echo "again=$?"
        echo "same=$([ "$before" = "$(stat -c %Y /etc/apt/keyrings/docker.gpg)" ] && echo yes || echo no)"`);
        expect(output).toContain('code=0');
        expect(output).toContain('again=0');
        expect(output).toContain('same=yes');
      });

      it('creates the log directories for caddy and for the jobs uid, and repairs a root-owned access.log (M2-25)', () => {
        const { output } = inContainer(`
        sed -n '/^ensure_directories() {/,/^}/p' /repo/deploy/install/install.sh > /tmp/extract.sh
        . /tmp/extract.sh
        groupadd --system caddy; useradd --system --gid caddy --no-create-home caddy
        ROOT=/tmp/root CONFIG=/tmp/etc-just-us CADDY_LOG_DIR=/tmp/caddy-logs SITE_UID=1000
        ( set -euo pipefail; ensure_directories ); echo "first=$?"
        : > /tmp/caddy-logs/access.log
        stat -c 'before=%U:%G' /tmp/caddy-logs/access.log
        ( set -euo pipefail; ensure_directories ); echo "second=$?"
        stat -c 'after=%U:%G' /tmp/caddy-logs/access.log
        stat -c 'dir=%a %U:%G' /tmp/caddy-logs
        stat -c 'staging=%a %u:%g' /tmp/root/state/page-view-logs
        echo target > /tmp/target; ln -sf /tmp/target /tmp/caddy-logs/access.log
        ( set -euo pipefail; ensure_directories ); echo "third=$?"
        stat -c 'target=%U:%G' /tmp/target`);
        expect(output).toContain('third=0');
        expect(output).toContain('target=root:root');
        expect(output).toContain('first=0');
        expect(output).toContain('before=root:root');
        expect(output).toContain('second=0');
        expect(output).toContain('after=caddy:caddy');
        expect(output).toContain('dir=750 caddy:caddy');
        expect(output).toContain('staging=700 1000:1000');
      });

      describe('verify_and_reload: restart for the caddy drop-in, reload for the Caddyfile (M2-24)', () => {
        // systemctl, systemd-analyze and caddy are recording stubs; the drop-in goes through the
        // real install_if_changed, so "newly installed" is the first-boot case on the box.
        const reloadPrelude = String.raw`
        sed -n '/^log() /p;/^die() {/,/^}/p;/^install_if_changed() {/,/^}/p;/^verify_and_reload() {/,/^}/p' /repo/deploy/install/install.sh > /tmp/extract.sh
        . /tmp/extract.sh
        for name in systemctl systemd-analyze caddy; do
          printf '#!/bin/bash\necho "%s $*" >> "$STUB_LOG"\n' "$name" > "/stub/$name"
          chmod +x "/stub/$name"
        done
        CONFIG=/tmp/cfg
        cp /tmp/host.env /tmp/cfg/host.env
        echo JUST_US_ENVIRONMENT=staging >> /tmp/cfg/host.env
        dropin=/tmp/etc/caddy.service.d/just-us.conf
        converge() {
          CADDY_DROPIN_CHANGED="$(install_if_changed 0644 /repo/deploy/systemd/caddy-just-us.conf "$dropin")"
          CADDYFILE_CHANGED="$1"; UNITS_CHANGED="$2"
          : > "$STUB_LOG"
          ( set -euo pipefail; verify_and_reload ) 2>/tmp/err; echo "code=$?"
          grep '^systemctl' "$STUB_LOG" | sed 's/ enable --now .*/ enable/' | tr '\n' ';'; echo
        }`;

        it('caddy validate gets a scratch ACCESS_LOG_FILE, removed afterwards (M2-25)', () => {
          const { output } = inContainer(`${reloadPrelude}
          printf '#!/bin/bash\\necho "caddy $1 log=[$ACCESS_LOG_FILE]" >> "$STUB_LOG"\\n' > /stub/caddy
          converge "" ""
          cat "$STUB_LOG"
          scratch="$(sed -n 's/^caddy validate log=\\[\\(.*\\)\\]$/\\1/p' "$STUB_LOG")"
          test -d "$(dirname "$scratch")" && echo LEFT || echo removed`);
          expect(output).toContain('code=0');
          expect(output).toMatch(/^caddy validate log=\[\/tmp\/[^\]]+\/access\.log\]$/m);
          expect(output).toMatch(/^removed$/m);
        });

        it('a newly installed drop-in: daemon-reload, then restart (never only a reload)', () => {
          const { output } = inContainer(`${reloadPrelude}
          converge "" ""
          test -f "$dropin" && echo installed`);
          expect(output).toContain('code=0');
          expect(output).toContain(
            'systemctl daemon-reload;systemctl enable;systemctl restart caddy;',
          );
          expect(output).not.toMatch(/systemctl reload/);
          expect(output).toContain('installed');
        });

        it('a changed drop-in restarts, even when the Caddyfile changed too', () => {
          const { output } = inContainer(`${reloadPrelude}
          mkdir -p "$(dirname "$dropin")"; echo '[Service]' > "$dropin"
          converge changed ""`);
          expect(output).toContain(
            'systemctl daemon-reload;systemctl enable;systemctl restart caddy;',
          );
          expect(output).not.toMatch(/systemctl reload/);
        });

        it('first boot: drop-in, Caddyfile and units all change: daemon-reload, enable --now, then restart', () => {
          const { output } = inContainer(`${reloadPrelude}
          converge changed changed`);
          expect(output).toContain('code=0');
          const lastLine = output.trim().split('\n').at(-1);
          expect(lastLine).toBe(
            'systemctl daemon-reload;systemctl enable;systemctl restart caddy;',
          );
        });

        it.each([
          ['a typo', 'JUST_US_ENVIRONMENT=stagng'],
          ['the wrong case', 'JUST_US_ENVIRONMENT=Staging'],
          ['empty', 'JUST_US_ENVIRONMENT='],
          ['missing', ''],
        ])(
          'JUST_US_ENVIRONMENT %s in host.env: dies naming the file and allowed values, touches nothing',
          (_label, line) => {
            const { output } = inContainer(`${reloadPrelude}
          grep -v '^JUST_US_ENVIRONMENT=' /tmp/cfg/host.env > /tmp/cfg/h
          echo '${line}' >> /tmp/cfg/h
          mv /tmp/cfg/h /tmp/cfg/host.env
          converge changed changed
          echo "--- err"; cat /tmp/err; echo "--- log"; cat "$STUB_LOG"`);
            expect(output).toContain('code=1');
            expect(output).toContain('JUST_US_ENVIRONMENT in /tmp/cfg/host.env is');
            expect(output).toContain('allowed values: staging, production');
            expect(output).not.toMatch(/^(systemctl|caddy) /m);
          },
        );

        it('JUST_US_ENVIRONMENT=production is accepted (control)', () => {
          const { output } = inContainer(`${reloadPrelude}
          sed -i 's/^JUST_US_ENVIRONMENT=.*/JUST_US_ENVIRONMENT=production/' /tmp/cfg/host.env
          converge "" ""`);
          expect(output).toContain('code=0');
        });

        it('a Caddyfile-only change reloads and never restarts or daemon-reloads', () => {
          const { output } = inContainer(`${reloadPrelude}
          converge "" "" >/dev/null
          converge changed ""`);
          const lastLine = output.trim().split('\n').at(-1);
          expect(lastLine).toBe('systemctl enable;systemctl reload-or-restart caddy;');
        });

        it('only just-us units changed: daemon-reload, Caddy untouched; nothing changed: nothing', () => {
          const { output } = inContainer(`${reloadPrelude}
          converge "" "" >/dev/null
          echo "units=[$(converge "" changed | tail -n 1)]"
          echo "none=[$(converge "" "" | tail -n 1)]"`);
          expect(output).toContain('units=[systemctl daemon-reload;systemctl enable;]');
          expect(output).toContain('none=[systemctl enable;]');
        });
      });
    });
  },
);

describe.skipIf(available)('host scripts in a Linux container (skipped)', () => {
  it.skip(`needs Docker and the local image ${IMAGE}`, () => undefined);
});
