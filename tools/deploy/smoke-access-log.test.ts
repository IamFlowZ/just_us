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
  /** Extra shell run by every request, before its line is logged; `$logs` is the log directory. */
  readonly onRequest?: string;
  /** The log before the run. */
  readonly existingLine?: string;
  /** Shell body of the journalctl stub. */
  readonly journalctl?: string;
  /** False: the log directory does not exist. */
  readonly logDirectory?: boolean;
  readonly uid?: number;
  /** Shell body of the docker stub (psql); unset: JUST_US_DATABASE is not set. */
  readonly psql?: string;
}

function runSmoke({
  loggedLine = CLEAN_LINE,
  onRequest = '',
  existingLine = CLEAN_LINE,
  journalctl = 'exit 0',
  logDirectory = true,
  uid = 0,
  psql,
}: Scenario): string {
  const directory = mkdtempSync(join(scratchRoot, 'run-'));
  const stubs = join(directory, 'bin');
  const logs = join(directory, 'caddy');
  mkdirSync(stubs);
  if (logDirectory) {
    mkdirSync(logs);
    writeFileSync(join(logs, 'access.log'), `${existingLine}\n`);
  }
  writeFileSync(join(directory, 'line'), loggedLine === null ? '' : `${loggedLine}\n`);
  const stub = (name: string, body: string): void => {
    writeFileSync(join(stubs, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(stubs, name), 0o755);
  };
  stub(
    'curl',
    `logs="$JUST_US_CADDY_LOG_DIR"
     for url in "$@"; do :; done
     echo "$*" >>"${directory}/requests"
     ${onRequest}
     [ -d "$JUST_US_CADDY_LOG_DIR" ] && cat "${directory}/line" >>"$JUST_US_CADDY_LOG_DIR/access.log"
     while [ $# -gt 0 ]; do case "$1" in -D|-o) : >"$2" ;; esac; shift; done
     printf 404`,
  );
  stub('id', `echo ${uid}`);
  stub('sleep', 'exit 0');
  stub('journalctl', `requests="${directory}/requests"\n${journalctl}`);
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
    ['an IPv4 address', '{"page_path":"203.0.113.9"}'],
    ['an IPv4 address after the referrer', '{"referrer_host":"a.example","x":"203.0.113.9"}'],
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

  const LOG_THE_URL = `case "$url" in *s15probe*) echo "{\\"page_path\\":\\"$url\\"}" >>"$logs/access.log" ;; esac`;
  const HOLDS_AN_ADDRESS = 'FAIL  access log holds an address, an IP or a request field';

  it('fails on the text of its own probes, which no visitor can know', () => {
    const output = runSmoke({ onRequest: LOG_THE_URL });
    expect(output).toContain(HOLDS_AN_ADDRESS);
    expect(output).not.toContain('s15probe');
  });

  it.each(['www.spaceprobe.example', '1.2.3.4.example', 'nonexistent.example'])(
    'a visitor’s referrer %s cannot fail it',
    (referrer) => {
      const output = runSmoke({ loggedLine: `{"page_path":"","referrer_host":"${referrer}"}` });
      expect(output).toContain('PASS  access log holds no address, IP or request field');
    },
  );

  it('reads only the lines this run added', () => {
    const output = runSmoke({ existingLine: '{"x":"203.0.113.9"}' });
    expect(output).toContain('PASS  access log holds no address, IP or request field');
  });

  describe('a roll at 00:00 UTC during the run', () => {
    const ROLLED = '$logs/access-2026-12-29T00-00-00.000-time.log';
    /** Rolls once, on the probe itself, so its line is the last one in the rolled file. */
    const rollAfter = (action: string): string =>
      `if [ ! -e "${ROLLED}" ]; then case "$url" in *Way) ${action}; mv "$logs/access.log" "${ROLLED}" ;; esac; fi`;

    it('passes a clean log', () => {
      const output = runSmoke({ onRequest: rollAfter(':') });
      expect(output).toContain('PASS  access log grew');
      expect(output).toContain('PASS  access log holds no address, IP or request field');
    });

    it('still finds a leak in the rolled file, and ignores its lines from before the run', () => {
      const leak = rollAfter(`echo "$url" >>"$logs/access.log"`);
      expect(runSmoke({ onRequest: leak })).toContain(HOLDS_AN_ADDRESS);
      expect(
        runSmoke({ onRequest: rollAfter(':'), existingLine: '{"x":"203.0.113.9"}' }),
      ).toContain('PASS  access log holds no address, IP or request field');
    });
  });

  describe('the caddy journal, where a request for an unknown Host would be logged', () => {
    it('passes without the probe text, after asking for the caddy unit only', () => {
      const output = runSmoke({ journalctl: 'case "$*" in *"-u caddy"*) echo reloaded ;; esac' });
      expect(output).toContain('PASS  unknown Host over http: answered (404)');
      expect(output).toContain('PASS  caddy journal holds no text from the probes');
    });

    it('fails when it repeats a probe', () => {
      const output = runSmoke({ journalctl: 'grep "Host: s15probe" "$requests"' });
      expect(output).toContain('FAIL  caddy journal holds text from a probe');
      expect(output).not.toMatch(/s15probe[0-9a-f]/);
    });

    it('fails when journalctl fails, and skips without root', () => {
      expect(runSmoke({ journalctl: 'exit 1' })).toContain(
        'FAIL  caddy journal: journalctl failed',
      );
      expect(runSmoke({ uid: 501 })).toContain('SKIP  caddy journal privacy (run with sudo)');
    });
  });

  it('fails when the web journal holds the token of the probed unsubscribe link (M4-01)', () => {
    const leak = 'case "$*" in *just-us-web*) grep "/unsubscribe/" "$requests" || true ;; esac';
    const output = runSmoke({ journalctl: leak });
    expect(output).toContain("FAIL  web journal holds text from a probe's URL");
    expect(output).not.toMatch(/s15probe[0-9a-f]/);
    expect(runSmoke({})).toContain('PASS  web journal holds no text from the probes');
  });

  it('expects /subscribe to be not found while the release says the digest is not available (M4-01)', () => {
    expect(runSmoke({})).toContain('PASS  GET /subscribe: 404 while sign-up is closed');
    const methodology = join(siteDirectory, 'client', 'methodology');
    mkdirSync(methodology);
    writeFileSync(join(methodology, 'index.html'), '<h2 id="email-digest">x</h2>');
    try {
      expect(runSmoke({})).toMatch(
        /FAIL {2}GET \/subscribe: status 404.*open in this release: true/,
      );
    } finally {
      rmSync(methodology, { recursive: true });
    }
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
    // page_path only: a stored referrer is a visitor's choice and must not fail every later deploy.
    expect(runSmoke({ psql: 'if grep -q referrer_host; then echo 9; else echo 0; fi' })).toContain(
      'PASS  page_views_daily holds no address or IP',
    );
    expect(runSmoke({ psql: 'exit 1' })).toMatch(/FAIL {2}page_views_daily: .*query failed/);
  });
});
