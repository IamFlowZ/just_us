import { describe, expect, it } from 'vitest';
import {
  guardLookupResultsVariants,
  stripQueryAndFragment,
  withoutEchoedUrl,
} from './no-echo-fetch.js';

const ORIGIN = 'http://127.0.0.1:4321';
const QUERY = '?address=200%20W%20Washington%20St';

describe('guardLookupResultsVariants', () => {
  it.each(['/lookup/results/', '/lookup/results//', '/lookup/results///', '//lookup//results/'])(
    'answers %s with a bare 303 to /lookup, query or not, any method',
    (path) => {
      for (const method of ['POST', 'GET', 'PUT']) {
        for (const suffix of ['', QUERY]) {
          const response = guardLookupResultsVariants(
            new Request(`${ORIGIN}${path}${suffix}`, { method }),
          );
          expect(response?.status, `${method} ${path}${suffix}`).toBe(303);
          expect(response?.headers.get('location')).toBe('/lookup');
          expect(response?.headers.get('cache-control')).toBe('no-store');
          expect(response?.body).toBeNull();
        }
      }
    },
  );

  it('leaves the exact route (the handler answers and logs it) and every other path alone', () => {
    for (const path of [
      '/lookup/results',
      `/lookup/results${QUERY}`,
      '/lookup',
      '/lookup/',
      '/lookup/resultsx/',
      '/',
    ]) {
      expect(
        guardLookupResultsVariants(new Request(`${ORIGIN}${path}`, { method: 'POST' })),
        path,
      ).toBeUndefined();
    }
  });
});

describe('withoutEchoedUrl', () => {
  it('strips the query and fragment from Location and drops the body of any redirect', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const response = withoutEchoedUrl(
        new Response(
          `<a href="/lookup/results${QUERY}">from ${ORIGIN}/lookup/results/${QUERY}</a>`,
          {
            status,
            headers: {
              location: `/lookup/results${QUERY}#top`,
              'content-type': 'text/html',
              'x-kept': 'yes',
            },
          },
        ),
      );
      expect(response.status).toBe(status);
      expect(response.headers.get('location')).toBe('/lookup/results');
      expect(response.headers.get('x-kept')).toBe('yes');
      expect(await response.text()).toBe('');
    }
  });

  it('passes every other response through untouched', () => {
    const page = new Response('<p>page</p>', { status: 200 });
    expect(withoutEchoedUrl(page)).toBe(page);
    const notFound = new Response('x', { status: 404 });
    expect(withoutEchoedUrl(notFound)).toBe(notFound);
  });

  it('strips absolute locations too', () => {
    expect(stripQueryAndFragment(`https://example.invalid/a/${QUERY}`)).toBe(
      'https://example.invalid/a/',
    );
    expect(stripQueryAndFragment('/lookup')).toBe('/lookup');
  });
});
