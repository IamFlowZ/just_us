/**
 * just-us-smoke's S15 (M2-25 §7.4): it must fail when the access log holds an address, an IP or a request
 * field, and also when the log did not grow or could not be read. The real script runs against a minimal
 * release and a stub `curl` that appends a line per request; `id`, `docker` and `sleep` are stubbed too.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const SMOKE_PATH = join(REPOSITORY_ROOT, 'deploy/bin/just-us-smoke');
const CLEAN_LINE =
  '{"level":"info","ts":1798470004.17,"logger":"http.log.access.access","msg":"handled request","duration":0.0044,"size":4,"status":404,"referrer_host":"","method":"GET","page_type":"other","page_path":""}';

let scratchRoot = '';
let siteDirectory = '';

interface Scenario {
  /** Appended to the log by every request; null: nothing is logged. */
  readonly loggedLine?: string | null;
  /** False: the log directory does not exist. */
  readonly logDirectory?: boolean;
  readonly uid?: number;
  /** Shell body of the docker stub (psql); unset: JUST_US_DATABASE is not set. */
  readonly psql?: string;
}

function runSmoke({ loggedLine = CLEAN_LINE, logDirectory = true, uid = 0, psql }: Scenario) {
  const directory = mkdtempSync(join(scratchRoot, 'run-'));
  const stubs = join(directory, 'bin');
  const logs = join(directory, 'caddy');
  mkdirSync(stubs);
  if (logDirectory) {
    mkdirSync(logs);
    writeFileSync(join(logs, 'access.log'), `${CLEAN_LINE}\n`);
  }
  writeFileSync(join(directory, 'line'), loggedLine === null ? '' : `${loggedLine}\n`);
  const stub = (name: string, body: string): void => {
    writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(stubs, name), 0o755);
  };
  stub(
    'curl',
    `[ -d "$JUST_US_CADDY_LOG_DIR" ] && cat "${directory}/line" >>"$JUST_US_CADDY_LOG_DIR/access.log"
     while [ $# -gt 0 ]; do case "$1" in -D|-o) : >"$2" ;; esac; shift; done
     printf 404`,
  );
  stub('id', `echo ${uid}`);
  stub('sleep', 'exit 0');
  stub('docker', psql ?? 'exit 1');
  const result = spawnSync('bash', [SMOKE_PATH, 'http://127.0.0.1:9', siteDirectory], {
    encoding: 'utf8',
    env: {
      PATH: `${stubs}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
      TMPDIR: scratchRoot,
      JUST_US_CADDY_LOG_DIR: logs,
      ...(psql === undefined ? {} : { JUST_US_DATABASE: 'justus_test_stub' }),
    },
  });
  return result.stdout;
}

beforeAll(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), 'smoke-access-log-'));
  siteDirectory = join(scratchRoot, 'release');
  mkdirSync(join(siteDirectory, 'client'), { recursive: true });
  writeFileSync(join(siteDirectory, 'client', 'index.html'), '<!doctype html>');
});
afterAll(() => {
  if (scratchRoot !== '') {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

describe('just-us-smoke S15: the access log', { timeout: 60_000 }, () => {
  it('passes a clean log that grew', () => {
    const output = runSmoke({});
    expect(output).toContain('PASS  address typed into a path: 404');
    expect(output).toMatch(/PASS {2}access log grew \(1 to \d+ lines\)/);
    expect(output).toContain('PASS  access log holds no address, IP or request field');
    expect(output).toContain('SKIP  page_views_daily privacy');
  });

  it.each([
    ['the typed address', '{"page_path":"/1%20Nonexistent%20Fixture%20Way"}'],
    ['the TRACE probe marker', '{"page_path":"PROBE"}'],
    ['an IPv4 address', '{"referrer_host":"203.0.113.9"}'],
    ['a "uri" key', '{"uri":"/"}'],
    ['a "request" key', '{"request":{}}'],
    ['a "client_ip" key', '{"client_ip":""}'],
  ])('fails on %s, and does not repeat it', (_name, loggedLine) => {
    const output = runSmoke({ loggedLine });
    expect(output).toMatch(
      /FAIL {2}access log holds an address, an IP or a request field \(first at line 2\)/,
    );
    expect(output).not.toContain(loggedLine);
  });

  it('fails when the log did not grow: an unwritten log would pass every privacy check', () => {
    expect(runSmoke({ loggedLine: null })).toContain(
      'FAIL  access log did not grow (1 to 1 lines)',
    );
  });

  it('skips without the directory (a laptop), and without root', () => {
    expect(runSmoke({ logDirectory: false })).toContain('SKIP  access-log privacy (no ');
    expect(runSmoke({ uid: 501 })).toContain('SKIP  access-log privacy (run with sudo)');
  });

  it('checks page_views_daily when the database is named; a failing query is a FAIL', () => {
    expect(runSmoke({ psql: 'cat >/dev/null; echo 0' })).toContain(
      'PASS  page_views_daily holds no address or IP',
    );
    expect(runSmoke({ psql: 'cat >/dev/null; echo 2' })).toMatch(
      /FAIL {2}page_views_daily: .*got '2'/,
    );
    expect(runSmoke({ psql: 'exit 1' })).toMatch(/FAIL {2}page_views_daily: .*query failed/);
  });
});
