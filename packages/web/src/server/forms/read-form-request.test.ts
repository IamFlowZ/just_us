/** The shared checks; the lookup and subscribe handler tests cover them through their pages. */
import { describe, expect, it } from 'vitest';
import { readFormRequest } from './read-form-request.js';

const URL_ENCODED = { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' };
const LIMIT_BYTES = 100;
const read = (path: string, init: RequestInit) =>
  readFormRequest(new Request(`http://127.0.0.1${path}`, init), LIMIT_BYTES);

describe('readFormRequest', () => {
  it('reads a url-encoded and a multipart form', async () => {
    const multipart = new FormData();
    multipart.set('field', 'value');
    for (const init of [{ headers: URL_ENCODED, body: 'field=value' }, { body: multipart }]) {
      const result = await readFormRequest(
        new Request('http://127.0.0.1/form', { method: 'POST', ...init }),
        10_000,
      );
      expect(result.kind === 'form' ? result.formData.get('field') : result.kind).toBe('value');
    }
  });

  it.each([
    ['a query before the method', '/form?x=1', { method: 'PUT' }, 'query-rejected'],
    ['GET', '/form', {}, 'method-redirect'],
    ['HEAD', '/form', { method: 'HEAD' }, 'method-redirect'],
    ['DELETE', '/form', { method: 'DELETE' }, 'method-not-allowed'],
    ['no type', '/form', { method: 'POST' }, 'unsupported-content-type'],
    [
      'a declared length over the limit',
      '/form',
      { method: 'POST', headers: { ...URL_ENCODED, 'content-length': '101' }, body: 'a=b' },
      'body-too-large',
    ],
    [
      'a broken multipart body',
      '/form',
      { method: 'POST', headers: { 'content-type': 'multipart/form-data' }, body: 'x' },
      'malformed-form',
    ],
  ] as const)('%s → %s', async (_label, path, init, kind) => {
    expect((await read(path, init)).kind).toBe(kind);
  });
});
