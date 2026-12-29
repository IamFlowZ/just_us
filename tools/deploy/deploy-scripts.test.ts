import { describe, expect, it } from 'vitest';
import {
  isExecutable,
  listRepositoryDirectory,
  readRepositoryFile,
  variableReference,
} from './deploy-files.js';

const scripts = [
  ...listRepositoryDirectory('deploy/bin')
    .filter((name) => name !== 'just-us-lib.sh')
    .map((name) => `deploy/bin/${name}`),
  ...listRepositoryDirectory('deploy/laptop').map((name) => `deploy/laptop/${name}`),
];
const everyShellFile = [
  ...scripts,
  'deploy/bin/just-us-lib.sh',
  'deploy/install/install.sh',
  'deploy/install/user-data.sh',
  'deploy/jobs/entrypoint.sh',
];
/** bash 4+ constructs that macOS's bash 3.2 lacks (M2-10 §3.9). */
const BASH4_CONSTRUCTS = [
  /declare -A/,
  /local -A/,
  /\bmapfile\b/,
  /\breadarray\b/,
  /\$\{[A-Za-z_]+,,\}/,
  /\$\{[A-Za-z_]+\^\^\}/,
];

describe('deploy scripts (M2-10 §3.9)', () => {
  it('never redirects a command run through capture() straight into a file (the aws snap writes nothing to an inherited file descriptor, staging 2026-12-28)', () => {
    const digest = readRepositoryFile('deploy/bin/just-us-digest');
    expect(digest).toContain('if "$@" | cat >"$scratch/partial"; then');
    for (const script of everyShellFile) {
      for (const line of readRepositoryFile(script).split('\n')) {
        if (/^\s*#/.test(line)) {
          continue;
        }
        // `aws … > file` (stdout to a file) is the broken shape; `$(aws …)`, pipes and `2>` are fine.
        expect(line, `${script}: ${line.trim()}`).not.toMatch(
          /\baws\s(?:(?!\||\$\().)*[^2&]>\s*["$A-Za-z/.]/,
        );
      }
    }
  });
  it('every systemctl call that lists failed units names the list-units verb (M2-26 dry run on staging, 2026-12-28)', () => {
    // `systemctl --failed 'just-us-*'` reads the pattern as the command verb and prints
    // "Unknown command verb", so the failed-units section was always empty.
    for (const script of everyShellFile) {
      const text = readRepositoryFile(script);
      for (const line of text.split('\n')) {
        if (/\bsystemctl\b.*--failed/.test(line)) {
          expect(line, `${script}: ${line.trim()}`).toMatch(/\bsystemctl\s+list-units\b/);
        }
      }
    }
  });
  it.each(scripts)('%s: shebang, strict mode, sources the lib, executable', (path) => {
    const text = readRepositoryFile(path);
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(text).toContain('set -euo pipefail');
    expect(text).toMatch(/^\. ".*just-us-lib\.sh"$/m);
    expect(isExecutable(path)).toBe(true);
  });

  it.each(everyShellFile)('%s: no set -x, no eval, no bash-4 constructs', (path) => {
    const text = readRepositoryFile(path);
    expect(text).not.toMatch(/^\s*set -[a-z]*x/m);
    expect(text).not.toMatch(/\beval\b/);
    for (const construct of BASH4_CONSTRUCTS) {
      expect(text).not.toMatch(construct);
    }
  });

  it.each(everyShellFile)(
    '%s: every rm of a variable path is guarded with ' + variableReference('...:?'),
    (path) => {
      for (const line of readRepositoryFile(path).split('\n')) {
        if (/(^|\s|')rm -/.test(line) && /\$/.test(line) && !line.trim().startsWith('#')) {
          expect(line).toMatch(/\$\{[A-Za-z_]+:\?\}/);
        }
      }
    },
  );

  it('the jobs entrypoint execs each word of its closed vocabulary and exits 2 otherwise', () => {
    const entrypoint = readRepositoryFile('deploy/jobs/entrypoint.sh');
    const words = [
      'ingest',
      'qa',
      'migrate',
      'web-role',
      'subscribe-role',
      'release-site',
      'fold-page-views',
      'digest',
      'sends-reconcile \\| subscriber-purge \\| subscriber-delete',
    ];
    for (const word of words) {
      expect(entrypoint).toMatch(new RegExp(`^  ${word}\\)\\n(.*\\n)*?    exec `, 'm'));
    }
    expect(entrypoint).toMatch(/usage\(\) \{[^}]*exit 2/);
    expect(entrypoint).toMatch(/^ {2}\*\)\n {4}usage/m);
    expect(isExecutable('deploy/jobs/entrypoint.sh')).toBe(true);
  });

  it('just-us-dump runs the dump-production recipe with both --sets, SSE, a size check, and prunes only uploaded files', () => {
    const dump = readRepositoryFile('deploy/bin/just-us-dump');
    expect(dump).toContain(
      '--set production_database "$JUST_US_DATABASE" --set dumps_directory "$JUST_US_DUMPS_DIR" dump-production',
    );
    // The monthly dump is kept for more than a year, so it leaves out what a person can have deleted (M4-01 §4.6).
    expect(dump).toContain(
      '--set dump_without_rows_of "subscribers subscriber_districts magic_link_tokens sends"',
    );
    expect(dump).toContain('--sse AES256');
    expect(dump).toContain('aws s3api head-object');
    expect(dump).toMatch(/if \[\[ -f "[^"]*\.uploaded" \]\]; then\n\s*rm -f/);
  });

  it('just-us-restore creates both group roles first, refuses an existing database, restores atomically, never drops', () => {
    const restore = readRepositoryFile('deploy/bin/just-us-restore');
    const roleAt = restore.indexOf('CREATE ROLE justus_web_reader NOLOGIN');
    const refuseAt = restore.indexOf('if database_exists "$target_database"; then');
    expect(refuseAt).toBeGreaterThan(-1);
    expect(roleAt).toBeGreaterThan(refuseAt);
    const writerRoleAt = restore.indexOf('CREATE ROLE justus_subscriber_writer NOLOGIN');
    expect(writerRoleAt).toBeGreaterThan(roleAt);
    expect(restore.indexOf('createdb -U justus')).toBeGreaterThan(writerRoleAt);
    expect(restore).toContain('--exit-on-error');
    expect(restore).toContain('--single-transaction');
    // dropdb appears only inside the message telling the operator what to run.
    expect(restore).not.toMatch(/^\s*docker exec[^\n]*dropdb/m);
  });

  it('just-us-write-secrets reads keys without echo and never prints them', () => {
    const secrets = readRepositoryFile('deploy/bin/just-us-write-secrets');
    expect(secrets.match(/read -r -s -p/g)).toHaveLength(3);
    expect(secrets).not.toMatch(/read (?!-r -s -p)/);
    expect(secrets).toContain('umask 077');
    expect(secrets).not.toMatch(
      /log "[^"]*\$(congress_key|openstates_key|owner_password|web_password|token|webhook_password|subscribe_password|subscribe_url|form_secret|mail_lines)/,
    );
  });

  it('install.sh pins the apt key fingerprints and the just checksum', () => {
    const install = readRepositoryFile('deploy/install/install.sh');
    expect(install).toMatch(/DOCKER_KEY_FINGERPRINT=[0-9A-F]{40}/);
    expect(install).toMatch(/CADDY_KEY_FINGERPRINT=[0-9A-F]{40}/);
    expect(install).toMatch(/JUST_SHA256=[0-9a-f]{64}/);
    expect(install).toContain('sha256sum -c');
  });

  it('forced releases and rollbacks wait for the release lock and fail if it never frees', () => {
    const release = readRepositoryFile('deploy/bin/just-us-site-release');
    expect(release).toMatch(
      /if \[\[ \$\{#force\[@\]\} -gt 0 \]\]; then\n\s*wait_for_lock site-release "\$RELEASE_LOCK_WAIT_SECONDS" \|\|\n\s*die /,
    );
    const rollback = readRepositoryFile('deploy/bin/just-us-site-rollback');
    expect(rollback).toMatch(
      /wait_for_lock site-release "\$RELEASE_LOCK_WAIT_SECONDS" \|\|\n\s*die /,
    );
    expect(readRepositoryFile('deploy/bin/just-us-lib.sh')).toMatch(/flock -w "\$seconds" 9/);
  });

  it('rollback refuses unless both the web and the jobs image of the target revision exist', () => {
    expect(readRepositoryFile('deploy/bin/just-us-site-rollback')).toContain(
      'for repository in just-us-web just-us-jobs; do',
    );
  });

  it('just-us-set-site-address validates a candidate host.env before replacing it or reloading', () => {
    const script = readRepositoryFile('deploy/bin/just-us-set-site-address');
    expect(script.indexOf('load_host_env')).toBeLessThan(script.indexOf('caddy validate'));
    expect(script.indexOf('caddy validate')).toBeLessThan(script.indexOf('mv -f "$candidate"'));
    expect(script.indexOf('mv -f "$candidate"')).toBeLessThan(
      script.indexOf('systemctl reload caddy'),
    );
  });

  it('first boot waits for the Elastic IP before seeding the site address', () => {
    const userData = readRepositoryFile('deploy/install/user-data.sh');
    expect(userData.indexOf('JUST_US_ELASTIC_IP" ]; do')).toBeLessThan(
      userData.indexOf('/srv/just-us/src/deploy/install/install.sh\n'),
    );
  });
});
