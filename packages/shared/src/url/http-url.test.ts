import { describe, expect, it } from 'vitest';
import { httpUrlSchema, parseHttpUrl, parseOptionalHttpUrl } from './http-url.js';

describe('parseHttpUrl (M2-18 U2)', () => {
  it.each([
    'https://iga.in.gov/legislative/2026/bills/house/1001',
    'http://www.congress.gov/bill/119th-congress/house-bill/1',
    'https://bioguide.congress.gov/bioguide/photo/B/B001307.jpg?x=1#top',
    'https://Example.ORG/Path',
  ])('accepts %s verbatim', (value) => {
    expect(parseHttpUrl(value)).toEqual({ ok: true, value });
  });

  it('trims surrounding whitespace and keeps the rest as given', () => {
    expect(parseHttpUrl('  https://iga.in.gov/x  \n')).toEqual({
      ok: true,
      value: 'https://iga.in.gov/x',
    });
  });

  it.each([
    ['javascript:alert(1)', { reason: 'scheme', scheme: 'javascript', host: null }],
    ['data:text/html,hi', { reason: 'scheme', scheme: 'data', host: null }],
    ['mailto:a@b.c', { reason: 'scheme', scheme: 'mailto', host: null }],
    ['ftp://x.y/z', { reason: 'scheme', scheme: 'ftp', host: 'x.y' }],
    ['/relative', { reason: 'not-a-url', scheme: null, host: null }],
    ['https://', { reason: 'not-a-url', scheme: null, host: null }],
    ['not a url at all', { reason: 'not-a-url', scheme: null, host: null }],
    ['', { reason: 'not-a-url', scheme: null, host: null }],
    ['http://127.0.0.1/', { reason: 'host', scheme: 'http', host: '127.0.0.1' }],
    ['http://[::1]/admin', { reason: 'host', scheme: 'http', host: '[::1]' }],
    ['https://localhost/x', { reason: 'host', scheme: 'https', host: 'localhost' }],
    ['https://a.orghttps://b.org/x', { reason: 'glued-urls', scheme: 'https', host: 'a.orghttps' }],
  ] as const)('rejects %s', (value, rejection) => {
    expect(parseHttpUrl(value)).toEqual({ ok: false, error: rejection });
  });

  it.each([
    'https://example.com/r?to=https://other.org',
    'https://example.com/r#https://other.org',
  ])('accepts %s: a second "://" after ? or # is not a glued URL', (value) => {
    expect(parseHttpUrl(value)).toEqual({ ok: true, value });
  });

  it('refuses an archive-style link with a second "://" in its path (documented)', () => {
    expect(
      parseHttpUrl('https://web.archive.org/web/2026/https://iga.in.gov/legislative/2026'),
    ).toEqual({
      ok: false,
      error: { reason: 'glued-urls', scheme: 'https', host: 'web.archive.org' },
    });
  });

  it.each([
    'https://user@iga.in.gov/x',
    'https://user:secret@iga.in.gov/x',
    'https://:secret@iga.in.gov/x',
  ])('refuses userinfo in %s with reason host, never echoing it', (value) => {
    const result = parseHttpUrl(value);
    expect(result).toEqual({
      ok: false,
      error: { reason: 'host', scheme: 'https', host: 'iga.in.gov' },
    });
    expect(JSON.stringify(result)).not.toMatch(/user|secret/);
  });

  it('still rejects a glued URL whose second "://" comes before the query', () => {
    expect(parseHttpUrl('https://a.orghttps://b.org/x?y=1').ok).toBe(false);
  });

  it('never carries the path, query or fragment in a rejection', () => {
    const result = parseHttpUrl('ftp://files.example.org/private/path?token=secret#frag');
    expect(JSON.stringify(result)).not.toMatch(/private|secret|frag/);
  });
});

describe('parseOptionalHttpUrl', () => {
  it.each([null, undefined, '', '   '])('%j → ok(null) with no rejection', (value) => {
    expect(parseOptionalHttpUrl(value)).toEqual({ ok: true, value: null });
  });

  it('checks a present value', () => {
    expect(parseOptionalHttpUrl('javascript:void(0)').ok).toBe(false);
    expect(parseOptionalHttpUrl('https://iga.in.gov/')).toEqual({
      ok: true,
      value: 'https://iga.in.gov/',
    });
  });
});

describe('httpUrlSchema', () => {
  it('parses to the trimmed value', () => {
    expect(httpUrlSchema.parse(' https://iga.in.gov/a ')).toBe('https://iga.in.gov/a');
  });

  it('fails with the reason, scheme and host only', () => {
    const result = httpUrlSchema.safeParse('javascript:alert(document.cookie)');
    expect(result.success).toBe(false);
    const message = result.error?.issues[0]?.message ?? '';
    expect(message).toContain('scheme; javascript://-');
    expect(message).not.toContain('cookie');
  });
});
