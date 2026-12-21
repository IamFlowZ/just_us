/** M2-18 U2, tester round: an independent accept/reject matrix for parseHttpUrl. */
import { describe, expect, it } from 'vitest';
import { parseHttpUrl, parseOptionalHttpUrl } from './http-url.js';

const REJECTED: ReadonlyArray<readonly [string, string]> = [
  // M2-18 review: userinfo is refused (reason host); it was in ACCEPTED before.
  ['userinfo', 'https://user@example.com/'],
  ['javascript', 'javascript:alert(1)'],
  ['javascript with host-shaped body', 'javascript://example.com/%0Aalert(1)'],
  ['uppercase javascript', 'JAVASCRIPT:alert(1)'],
  ['data', 'data:text/html;base64,PHNjcmlwdD4='],
  ['ftp', 'ftp://example.com/file'],
  ['mailto', 'mailto:a@example.com'],
  ['file', 'file:///etc/passwd'],
  ['protocol-relative', '//example.com/x'],
  ['relative path', '/legislators/x'],
  ['bare host', 'example.com'],
  ['empty scheme-only', 'https://'],
  ['scheme without slashes', 'https:example'],
  ['glued double url', 'https://site.orghttps://www.site.org/s46'],
  ['glued with http then https', 'http://a.orghttps://b.org'],
  ['space inside host', 'https://exa mple.com'],
  ['single label host', 'http://localhost/'],
  ['single label host 2', 'http://intranet/x'],
  ['ipv4 literal', 'http://192.168.0.1/'],
  ['ipv6 literal', 'http://[::1]/'],
  ['empty string', ''],
  ['whitespace only', '   '],
  ['numeric tld', 'http://example.123/'],
  ['wss', 'wss://example.com/'],
  ['blob', 'blob:https://example.com/uuid'],
];

const ACCEPTED: ReadonlyArray<readonly [string, string]> = [
  ['http', 'http://example.com/a?b=c#d'],
  ['https', 'https://www.example.com'],
  ['uppercase scheme', 'HTTPS://Example.COM/Path'],
  ['port', 'https://example.com:8443/x'],
  ['trailing dot host', 'https://example.com./x'],
  ['punycode IDN', 'https://xn--bcher-kva.example/'],
  ['unicode IDN', 'https://bücher.example/'],
  ['query with a url inside', 'https://example.com/redirect?to=https%3A%2F%2Fother.org'],
];

describe('parseHttpUrl matrix', () => {
  it.each(REJECTED)('rejects %s', (_name, value) => {
    expect(parseHttpUrl(value).ok).toBe(false);
  });

  it.each(ACCEPTED)('accepts %s', (_name, value) => {
    expect(parseHttpUrl(value).ok).toBe(true);
  });

  it('trims surrounding whitespace including newlines and tabs', () => {
    expect(parseHttpUrl('\n\t https://example.com/x \r\n')).toEqual({
      ok: true,
      value: 'https://example.com/x',
    });
  });

  it('a URL whose query contains a literal second "://" is accepted (the glued check covers the path only)', () => {
    expect(parseHttpUrl('https://example.com/r?to=https://other.org')).toEqual({
      ok: true,
      value: 'https://example.com/r?to=https://other.org',
    });
  });

  it('a rejection never contains the path, query, fragment or credentials', () => {
    const secret = 'SECRET-TOKEN-123';
    for (const value of [
      `ftp://user:${secret}@example.com/${secret}?q=${secret}#${secret}`,
      `javascript:alert('${secret}')`,
      `http://192.168.0.1/${secret}?x=${secret}`,
      `https://a.orghttps://b.org/${secret}`,
    ]) {
      const result = parseHttpUrl(value);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(JSON.stringify(result.error)).not.toContain(secret);
      }
    }
  });

  it('parseOptionalHttpUrl: blank is ok(null); a bad value still rejects', () => {
    expect(parseOptionalHttpUrl('  ')).toEqual({ ok: true, value: null });
    expect(parseOptionalHttpUrl('ftp://example.com').ok).toBe(false);
  });
});
