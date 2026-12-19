import { GEO_ERROR_CODES } from '@just-us/geo';
import {
  HttpAbortedError,
  HttpHostPausedError,
  HttpRetryExhaustedError,
  HttpStatusError,
  JustUsError,
  SHARED_ERROR_CODES,
} from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  classifyLookupFailure,
  LOOKUP_OUTCOME_KINDS,
  lookupOutcomeKindOf,
} from './lookup-outcome.js';

const ENDPOINT = 'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress';

/** An error carrying only a code: the classifier reads codes (and HttpStatusError's status). */
const coded = (code: string): JustUsError => new JustUsError({ code, message: code });

const status = (code: number): HttpStatusError =>
  new HttpStatusError({ endpoint: ENDPOINT, status: code, headers: {}, bodyPreview: '' });

describe('classifyLookupFailure (design §5)', () => {
  it('an abort is the deadline unless the request’s own signal fired (the client left)', () => {
    const aborted = new HttpAbortedError({
      endpoint: ENDPOINT,
      cause: new DOMException('t', 'TimeoutError'),
    });
    expect(classifyLookupFailure(aborted, false)).toBe('census-unavailable');
    expect(classifyLookupFailure(aborted, true)).toBe('client-gone');
    expect(classifyLookupFailure(new DOMException('x', 'TimeoutError'), false)).toBe(
      'census-unavailable',
    );
    expect(classifyLookupFailure(new DOMException('x', 'AbortError'), true)).toBe('client-gone');
  });

  it('retry exhaustion, a host pause and an unexpected miss are the Census being unavailable', () => {
    const errors = [
      new HttpRetryExhaustedError({ endpoint: ENDPOINT, reason: 'max-attempts', attempts: [] }),
      new HttpHostPausedError({
        host: 'geocoding.geo.census.gov',
        endpoint: ENDPOINT,
        pausedUntil: '2026-12-19T12:00:00.000Z',
        attempts: [],
      }),
      coded(SHARED_ERROR_CODES.HTTP_UNEXPECTED_MISS),
    ];
    for (const error of errors) {
      expect(classifyLookupFailure(error, false), error.code).toBe('census-unavailable');
      // Not an abort, so it keeps its kind even when the client has also left.
      expect(classifyLookupFailure(error, true), error.code).toBe('census-unavailable');
    }
  });

  it('an HTTP status is the Census being unavailable from 500 up, and our failure below', () => {
    expect(classifyLookupFailure(status(500), false)).toBe('census-unavailable');
    expect(classifyLookupFailure(status(503), false)).toBe('census-unavailable');
    expect(classifyLookupFailure(status(499), false)).toBe('failed');
    expect(classifyLookupFailure(status(400), false)).toBe('failed');
  });

  it('a contract violation or a schema mismatch is the Census changing shape', () => {
    expect(classifyLookupFailure(coded(GEO_ERROR_CODES.GEO_CENSUS_CONTRACT_VIOLATION), false)).toBe(
      'census-contract-violation',
    );
    expect(classifyLookupFailure(coded(SHARED_ERROR_CODES.HTTP_SCHEMA_MISMATCH), false)).toBe(
      'census-contract-violation',
    );
  });

  it('a district reference error is its own kind', () => {
    expect(classifyLookupFailure(coded(GEO_ERROR_CODES.GEO_DISTRICT_REFERENCE), false)).toBe(
      'district-reference',
    );
  });

  it('anything else is a failure: database errors, our own codes, non-errors', () => {
    expect(classifyLookupFailure(new Error('connection refused'), false)).toBe('failed');
    expect(classifyLookupFailure(coded('WEB_DATABASE_UNAVAILABLE'), false)).toBe('failed');
    expect(classifyLookupFailure(coded(SHARED_ERROR_CODES.HTTP_FIXTURE_MISSING), false)).toBe(
      'failed',
    );
    expect(classifyLookupFailure('a string', false)).toBe('failed');
    expect(classifyLookupFailure(undefined, true)).toBe('failed');
  });
});

describe('lookupOutcomeKindOf', () => {
  it('reports a miss by its own kind; every kind is in the vocabulary', () => {
    expect(
      lookupOutcomeKindOf({
        kind: 'miss',
        miss: { kind: 'ambiguous', matchCount: 2, benchmark: 'current' },
      }),
    ).toBe('ambiguous');
    expect(lookupOutcomeKindOf({ kind: 'busy' })).toBe('busy');
    expect(LOOKUP_OUTCOME_KINDS).toContain(lookupOutcomeKindOf({ kind: 'query-rejected' }));
  });
});
