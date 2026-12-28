import { describe, expect, it } from 'vitest';
import { buildOwnHosts, toStoredReferrerHost } from './referrer-host.js';

const NO_OWN_HOSTS = buildOwnHosts([]);
const stored = (raw: string): string => toStoredReferrerHost(raw, NO_OWN_HOSTS);

describe('toStoredReferrerHost (M2-25 §3.3)', () => {
  it.each([
    ['www.google.com', 'www.google.com'],
    ['WWW.Google.COM', 'www.google.com'],
    ['www.example.org:8443', 'www.example.org'],
    ['t.co', 't.co'],
    ['news-24.example.co.uk', 'news-24.example.co.uk'],
    ['1.2.3.example', '1.2.3.example'],
    ['v1-2-3.example', 'v1-2-3.example'],
    ['xn--bcher-kva.example', 'xn--bcher-kva.example'],
    [`${'a'.repeat(30)}.example`, `${'a'.repeat(30)}.example`],
    ['abcdefghijklm99.example', 'abcdefghijklm99.example'],
  ])('keeps %s', (raw, expected) => {
    expect(stored(raw)).toBe(expected);
  });

  it.each([
    ['nothing', ''],
    ['a bare name', 'localhost'],
    ['an IPv4 address', '203.0.113.9'],
    ['an IPv4 address with a port', '203.0.113.9:80'],
    ['a name that embeds an IPv4 address', '203.0.113.7.nip.io'],
    ['the same with a prefix', 'www.203.0.113.7.nip.io'],
    ['the same with dashes', '203-0-113-7.sslip.example'],
    ['a cloud hostname', 'ec2-203-0-113-7.compute-1.example.com'],
    ['a mix of dots and dashes', 'host-203-0.113.7.example'],
    ['a last label starting with a digit', 'example.9com'],
    ['a trailing dot', 'example.com.'],
    ['an empty label', 'example..com'],
    ['a space', 'exa mple.com'],
    ['a path', 'example.com/path'],
    ['an @', 'user@example.com'],
    ['a street address', '1-nonexistent-fixture-way.example'],
    ['a street address as a later label', 'x.1-nonexistent.example'],
    ['a ZIP code', 'in-46999.example'],
    ['a label over 30 characters', `${'a'.repeat(31)}.example`],
    ['a key-like label', 'abcdefghijklmn99.example'],
    ['over 60 characters', `${'a.'.repeat(27)}example`],
  ])('refuses %s', (_name, raw) => {
    expect(stored(raw)).toBe('');
  });
});

describe('this site’s own hosts are no referrer (M2-30: Referrer-Policy same-origin)', () => {
  const ownHosts = buildOwnHosts(['just-us.fyi', 'www.just-us.fyi']);

  it.each([
    ['the apex', 'just-us.fyi'],
    ['www', 'www.just-us.fyi'],
    ['mixed case', 'WWW.Just-Us.FYI'],
    ['a port', 'just-us.fyi:443'],
    ['www with a port', 'www.just-us.fyi:8443'],
  ])('%s', (_name, raw) => {
    expect(toStoredReferrerHost(raw, ownHosts)).toBe('');
  });

  it.each(['just-us.fyi.evil.example', 'not-just-us.fyi', 'blog.just-us.fyi', 'just-us.example'])(
    'a lookalike or another host is kept as its own: %s',
    (raw) => {
      expect(toStoredReferrerHost(raw, ownHosts)).toBe(raw);
    },
  );

  it('derives www from the apex and the apex from www, and skips an empty WWW_SITE_ADDRESS', () => {
    const both = ['staging.just-us.fyi', 'www.staging.just-us.fyi'];
    expect([...buildOwnHosts(['Staging.just-us.fyi:443', ''])]).toEqual(both);
    expect([...buildOwnHosts(['www.staging.just-us.fyi'])]).toEqual(both);
    expect(NO_OWN_HOSTS.size).toBe(0);
  });
});
