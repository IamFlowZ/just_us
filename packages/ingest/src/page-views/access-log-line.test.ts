import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAccessLogLine } from './access-log-line.js';
import { PAGE_TYPES } from './page-view-key.js';

const fixtureText = readFileSync(new URL('./fixtures/access-log.ndjson', import.meta.url), 'utf8');
const lines = fixtureText.split('\n').filter((line) => line !== '');

const valid = { msg: 'handled request', ts: 1798470004.5, status: 200 };
const parse = (overrides: Readonly<Record<string, unknown>>) =>
  parseAccessLogLine(JSON.stringify({ ...valid, ...overrides }));

describe('the recorded access log (tools/deploy/caddyfile.access-log.container.test.ts)', () => {
  it('parses every line, adversarial requests included', () => {
    expect(lines.length).toBeGreaterThan(25);
    for (const line of lines) {
      expect(parseAccessLogLine(line).ok, line).toBe(true);
    }
  });

  it('holds no IP, user agent, cookie, query, body or address in any field', () => {
    expect(fixtureText).not.toMatch(/nonexistent|leak-marker/i);
    expect(fixtureText).not.toMatch(/(?:\d{1,3}\.){3}\d{1,3}/);
    expect(fixtureText).not.toMatch(/"(?:request|uri|headers|remote_ip|client_ip|host|user_id)"/);
  });
});

describe('parseAccessLogLine', () => {
  it('reads the fields of a page view', () => {
    expect(parseAccessLogLine(lines[1] ?? '')).toEqual({
      ok: true,
      value: {
        at: expect.any(Date),
        status: 200,
        pageType: 'bill',
        method: 'GET',
        referrerHost: 'WWW.Google.com',
        pagePath: '/bills/us/119/hr/1',
      },
    });
  });

  it('defaults the fields the automatic HTTPS redirect does not carry', () => {
    expect(parse({ status: 308 })).toEqual({
      ok: true,
      value: {
        at: new Date(1798470004500),
        status: 308,
        pageType: 'other',
        method: 'OTHER',
        referrerHost: '',
        pagePath: '',
      },
    });
  });

  it.each(PAGE_TYPES)('accepts the page type %s', (page_type) => {
    expect(parse({ page_type }).ok).toBe(true);
  });

  it.each([
    ['a torn line', '{"level":"info","ts":17984'],
    ['an empty string', ''],
  ])('%s is not-json', (_name, line) => {
    expect(parseAccessLogLine(line)).toEqual({ ok: false, error: 'not-json' });
  });

  it.each([
    ['another message', { msg: 'NOP' }],
    ['an unknown page type', { page_type: 'digest' }],
    ['a raw method', { method: 'PATCH' }],
    ['a path with a space', { page_path: '/1 Nonexistent Fixture Way' }],
    ['a path with a query', { page_path: '/lookup?x=1' }],
    ['a path with a trailing newline', { page_path: '/lookup\n' }],
    ['a status out of range', { status: 700 }],
    ['a time no date can print', { ts: 1e15 }],
    ['a missing time', { ts: undefined }],
  ])('%s is unexpected-shape, and the text is not repeated', (_name, overrides) => {
    expect(parse(overrides)).toEqual({ ok: false, error: 'unexpected-shape' });
  });

  it('JSON that is not an object is unexpected-shape', () => {
    expect(parseAccessLogLine('null')).toEqual({ ok: false, error: 'unexpected-shape' });
  });
});
