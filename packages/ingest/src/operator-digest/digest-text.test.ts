import { describe, expect, it } from 'vitest';
import {
  isCanonicalPath,
  toDigestText,
  toPublishedPath,
  toReferrerHost,
  toReleaseName,
  toUnitName,
} from './digest-text.js';

const clean = (raw: string): string => toDigestText(raw, 200);

describe('toDigestText', () => {
  it.each([
    ['an e-mail address', 'mail someone@example.com now', 'mail [removed] now'],
    ['an IPv4 address', 'from 203.0.113.7 again', 'from [removed] again'],
    ['an IPv4 address with a port', 'from 203.0.113.7:443', 'from [removed]:443'],
    ['a dashed IPv4 address', 'ip-203-0-113-7', 'ip-[removed]'],
    ['an IPv6 address', 'from 2001:db8::7 again', 'from [removed] again'],
    ['an IPv6 address with a port', 'from [2001:db8::7]:443', 'from [[removed]]:443'],
    ['an IPv6 address before a colon', '2001:db8::7: refused', '[removed]: refused'],
    ['a loopback address', 'to ::1 failed', 'to [removed] failed'],
    ['a key in a query', 'GET ?api_key=abc123&x=1', 'GET ?api_key=[removed]'],
    ['a key in a header', 'X-API-KEY: abc123 sent', 'X-API-KEY=[removed] sent'],
    ['a bearer token', 'Authorization: Bearer abc.def sent', 'Authorization=[removed] sent'],
    ['a quoted secret', '"password": "a b c" set', '"password=[removed] set'],
    ['a bare key', `sent ${'a1b2'.repeat(10)} there`, 'sent [removed] there'],
    ['a ZIP code', 'near 46999.', 'near [removed].'],
    ['a ZIP+4', 'near 46999-1234', 'near [removed]'],
    ['a ZIP after a comma', 'Nowhere,46999', 'Nowhere,[removed]'],
  ])('removes %s', (_name, raw, expected) => {
    expect(clean(raw)).toBe(expected);
  });

  it.each([
    '1 Nonexistent Fixture Way, Nowhere, IN 46999',
    '1 nonexistent fixture way, nowhere, in 46999',
    '1%20Nonexistent%20Fixture%20Way%2C%20Nowhere%2C%20IN%2046999',
    '1%2520Nonexistent%2520Fixture%2520Way',
    '1+Nonexistent+Fixture+Way,+Nowhere,+IN+46999',
    '1-nonexistent-fixture-way-nowhere-in-46999',
    '1_nonexistent_fixture_way_nowhere_in_46999',
    '1 Nonex\u200bistent Fixture\u202e Way',
    '7890 n 500 w',
    '１ Nonexistent Fixture Way',
  ])('removes the address in %j', (address) => {
    const text = clean(`lookup of ${address} failed`);
    expect(text).toContain('[removed]');
    expect(text).not.toMatch(/nonexistent|fixture|46999|7890/i);
    expect(text).toMatch(/^lookup of /);
  });

  it.each([
    'last run at 03:15:11',
    '0.116% (61 of 52,410 live positions)',
    'slug /bills/us/119/hr/10545',
    'us-119-hr-10545 waits',
    'just-us-ingest-federal.service failed (timeout 15); see just-us-logs --unit ingest-federal',
    '2026-12-28T08:15:11.000Z',
    'votes 119-2-00244',
  ])('keeps %j', (raw) => {
    expect(clean(raw)).toBe(raw);
  });

  it('spells signs and accents in ASCII', () => {
    expect(clean('≤ 0.500% · Peña — “x” … → 日')).toBe('<= 0.500% - Pena - "x" ... -> ?');
  });

  it('keeps one line, so text cannot forge a heading', () => {
    expect(clean('a\r\nALERTS\u2028b\tc\u0000d\u001b[31m')).toBe('a ALERTS b c d [31m');
  });

  it('truncates after redaction', () => {
    expect(toDigestText('abcdefghij', 8)).toBe('abcde...');
    expect(toDigestText(`${'x'.repeat(190)} 203.0.113.7`, 200)).not.toMatch(/203/);
  });

  it('drops what lies past the scanned length', () => {
    expect(toDigestText(`${'word '.repeat(100)}203.0.113.7`, 1_000)).not.toMatch(/203/);
  });

  it.each([
    ['separators', '1 '.repeat(50_000)],
    ['colons', ':'.repeat(100_000)],
    ['at signs', 'a@'.repeat(50_000)],
    ['percent signs', '%25'.repeat(40_000)],
    ['words', '1 a b c d '.repeat(20_000)],
  ])('stays fast on a long run of %s', (_name, hostile) => {
    const startedAt = process.cpuUsage().user;
    expect(toDigestText(hostile, 200).length).toBeLessThanOrEqual(200);
    // Input is cut to 500 characters before any pattern runs; a quadratic scan of all of it takes seconds.
    expect(process.cpuUsage().user - startedAt).toBeLessThan(1_000_000);
  });
});

describe('toUnitName', () => {
  it.each(['just-us-qa.service', 'just-us-unit-failed@just-us-dump.service.service'])(
    'keeps %s',
    (unit) => {
      expect(toUnitName(unit, 60)).toBe(unit);
    },
  );

  it.each([
    'someone@example.com',
    'just-us-someone@example.com.service',
    'just-us-203.0.113.7.service',
    'just-us-46999.service',
  ])('does not print %s', (unit) => {
    expect(toUnitName(unit, 60)).toBe('[removed]');
  });
});

describe('visitor text', () => {
  it('prints a path only when it is a published page', () => {
    const published = new Set(['/', '/bills/us/119/hr/10545', '/A', '/a b']);
    expect(toPublishedPath('/', published)).toBe('/');
    expect(toPublishedPath('/bills/us/119/hr/10545', published)).toBe('/bills/us/119/hr/10545');
    expect(toPublishedPath('/1-nonexistent-fixture-way', published)).toBeNull();
    expect(toPublishedPath('/A', published)).toBeNull();
    expect(toPublishedPath('/a b', published)).toBeNull();
  });

  it('never looks up a path that could leave the release', () => {
    expect(isCanonicalPath('/../../etc')).toBe(false);
    expect(isCanonicalPath('//')).toBe(true);
    expect(isCanonicalPath(`/${'a'.repeat(120)}`)).toBe(false);
  });

  it('uses the stored-referrer rule of M2-25', () => {
    expect(toReferrerHost('news.example.com', new Set())).toBe('news.example.com');
    expect(toReferrerHost('news.example.com', new Set(['news.example.com']))).toBeNull();
    expect(toReferrerHost('203.0.113.7', new Set())).toBeNull();
    expect(toReferrerHost('1-nonexistent.example.com', new Set())).toBeNull();
  });
});

it('accepts release names only', () => {
  expect(toReleaseName('20261227T090008Z-6ab14a7')).toBe('20261227T090008Z-6ab14a7');
  expect(toReleaseName('20261227T090008Z-6ab14a7.partial')).toBeNull();
  expect(toReleaseName('46999')).toBeNull();
});
