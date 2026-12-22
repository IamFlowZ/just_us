/**
 * M2-22: `www_site_address` (deploy/bin/just-us-lib.sh) decides the Caddyfile's WWW_SITE_ADDRESS,
 * the second site address Caddy redirects to the apex. Only a registrable apex gets one. A www. name
 * where none resolves (a subdomain, an IP literal, localhost, the EC2 hostname) would only produce
 * failing certificate attempts, so those get nothing. Run as
 * just-us-set-site-address runs it: the lib sourced under `bash -euo pipefail`, called in $( ).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const LIBRARY_PATH = join(REPOSITORY_ROOT, 'deploy/bin/just-us-lib.sh');

function wwwSiteAddress(host: string): { readonly status: number | null; readonly stdout: string } {
  const script = '. "$0"; www="$(www_site_address "$1")"; printf "%s" "$www"';
  const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script, LIBRARY_PATH, host], {
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout };
}

describe('www_site_address (M2-22)', () => {
  it.each([
    ['just-us.fyi', 'www.just-us.fyi'],
    ['example.org', 'www.example.org'],
  ])('a registrable apex %s gets %s', (host, expected) => {
    expect(wwwSiteAddress(host)).toEqual({ status: 0, stdout: expected });
  });

  it.each([
    ['an EC2 public hostname', 'ec2-3-14-15-92.us-east-2.compute.amazonaws.com'],
    ['localhost', 'localhost'],
    ['a .localhost name', 'just-us.localhost'],
    ['a host that is already www.', 'www.just-us.fyi'],
    ['an empty host', ''],
    ['a subdomain (no www. record exists for it)', 'staging.just-us.fyi'],
    ['a deeper subdomain', 'a.staging.example.org'],
    ['an IPv4 literal', '3.14.15.92'],
    ['a two-part numeric host', '10.0'],
    ['an IPv6 literal', '2600:1f16::1'],
    ['a bracketed IPv6 literal', '[::1]'],
    ['a host with a port', 'just-us.fyi:443'],
  ])('%s gets nothing', (_label, host) => {
    expect(wwwSiteAddress(host)).toEqual({ status: 0, stdout: '' });
  });
});
