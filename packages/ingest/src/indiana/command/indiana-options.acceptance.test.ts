/**
 * Acceptance tests for the CLI flags and bill-sync-mode resolution (AC6: "--since uses updated_since
 * ∪ action_since; --full rescans"), derived from docs/design/M1-06-open-states.md §3.12/§7.2,
 * independently of the implementer's own tests.
 */
import { describe, expect, it } from 'vitest';
import {
  parseBillFlags,
  parseBulkSource,
  parseSinceFlag,
  resolveBillSyncMode,
  validateIndianaIngestFlags,
} from './indiana-options.js';

const NO_FLAGS = {
  session: undefined,
  since: undefined,
  full: false,
  fromBulk: undefined,
  bill: [],
  dryRun: false,
  recordFixtures: undefined,
};

describe('validateIndianaIngestFlags: mutual exclusions', () => {
  it.each([
    [{ since: '2026-09-01', full: true }],
    [{ since: '2026-09-01', bill: ['HB 1001'] }],
    [{ full: true, fromBulk: '/tmp/x.zip' }],
    [{ bill: ['HB 1001'], fromBulk: '/tmp/x.zip' }],
    [{ since: '2026-09-01', full: true, bill: ['HB 1001'], fromBulk: '/tmp/x.zip' }],
  ])('rejects %j as mutually exclusive', (overrides) => {
    const result = validateIndianaIngestFlags({ ...NO_FLAGS, ...overrides });
    expect(result.ok).toBe(false);
  });

  it('accepts exactly one of since/full/fromBulk/bill', () => {
    expect(validateIndianaIngestFlags({ ...NO_FLAGS, since: '2026-09-01' }).ok).toBe(true);
    expect(validateIndianaIngestFlags({ ...NO_FLAGS, full: true }).ok).toBe(true);
    expect(validateIndianaIngestFlags({ ...NO_FLAGS, fromBulk: '/tmp/x.zip' }).ok).toBe(true);
    expect(validateIndianaIngestFlags({ ...NO_FLAGS, bill: ['HB 1001'] }).ok).toBe(true);
  });

  it('accepts none of them (defaults to incremental-or-full at resolution time)', () => {
    expect(validateIndianaIngestFlags(NO_FLAGS).ok).toBe(true);
  });

  it('rejects malformed raw input (wrong types)', () => {
    expect(validateIndianaIngestFlags({ full: 'yes' }).ok).toBe(false);
  });
});

describe('parseSinceFlag', () => {
  it('accepts a bare YYYY-MM-DD date as UTC midnight', () => {
    const result = parseSinceFlag('2026-09-01');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.toISOString()).toBe('2026-09-01T00:00:00.000Z');
    }
  });

  it('accepts an ISO date-time with an explicit offset', () => {
    const result = parseSinceFlag('2026-09-01T14:30:00-05:00');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.toISOString()).toBe('2026-09-01T19:30:00.000Z');
    }
  });

  it('rejects garbage input', () => {
    expect(parseSinceFlag('not a date').ok).toBe(false);
    expect(parseSinceFlag('').ok).toBe(false);
  });
});

describe('parseBulkSource: the https://data.openstates.org host rule', () => {
  it('accepts a local filesystem path (no scheme)', () => {
    const result = parseBulkSource('/home/dakota/Downloads/in_2026_csv.zip');
    expect(result).toEqual({
      ok: true,
      value: { kind: 'path', path: '/home/dakota/Downloads/in_2026_csv.zip' },
    });
  });

  it('accepts a relative-looking path with no URL scheme', () => {
    const result = parseBulkSource('./fixtures/in_2026_csv.zip');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.kind).toBe('path');
    }
  });

  it('accepts an https URL on data.openstates.org', () => {
    const result = parseBulkSource('https://data.openstates.org/sessions/in/2026/in_2026_csv.zip');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({
        kind: 'url',
        url: new URL('https://data.openstates.org/sessions/in/2026/in_2026_csv.zip'),
      });
    }
  });

  it('rejects a plain http (non-https) URL on the right host', () => {
    const result = parseBulkSource('http://data.openstates.org/sessions/in/2026/in_2026_csv.zip');
    expect(result.ok).toBe(false);
  });

  it('rejects an https URL on the wrong host', () => {
    const result = parseBulkSource('https://evil.example.com/in_2026_csv.zip');
    expect(result.ok).toBe(false);
  });

  it('rejects an unparseable URL-shaped string', () => {
    const result = parseBulkSource('https://');
    expect(result.ok).toBe(false);
  });
});

describe('parseBillFlags', () => {
  it('normalizes and deduplicates repeated --bill values that display the same', () => {
    const result = parseBillFlags(['HB 1065', 'hb 1065', 'HB1065']);
    expect(result).toEqual({ ok: true, value: ['HB 1065'] });
  });

  it('keeps distinct bills in the given order', () => {
    const result = parseBillFlags(['HB 1065', 'SB 164']);
    expect(result).toEqual({ ok: true, value: ['HB 1065', 'SB 164'] });
  });

  it('rejects a value that is not an Indiana bill identifier', () => {
    expect(parseBillFlags(['not a bill']).ok).toBe(false);
  });
});

describe('resolveBillSyncMode: precedence (fromBulk > bill > full > since > watermark > full)', () => {
  const watermark = new Date('2026-09-20T00:00:00Z');

  it('with no flags and no watermark, resolves to a full scan', () => {
    const result = resolveBillSyncMode({ ...NO_FLAGS }, null);
    expect(result).toEqual({ ok: true, value: { kind: 'full', origin: 'no-watermark' } });
  });

  it('with no flags but a prior watermark, resolves to incremental with the 1-day overlap applied', () => {
    const result = resolveBillSyncMode({ ...NO_FLAGS }, watermark);
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === 'incremental') {
      expect(result.value.updatedSince.toISOString()).toBe('2026-09-19T00:00:00.000Z'); // watermark - 1 day
      expect(result.value.origin).toBe('watermark');
    } else {
      throw new Error('expected an incremental mode');
    }
  });

  it('--since overrides the watermark', () => {
    const result = resolveBillSyncMode({ ...NO_FLAGS, since: '2026-09-25' }, watermark);
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === 'incremental') {
      expect(result.value.updatedSince.toISOString()).toBe('2026-09-25T00:00:00.000Z');
      expect(result.value.origin).toBe('flag');
    } else {
      throw new Error('expected an incremental mode');
    }
  });

  it('--full overrides --since (mutually exclusive at the flag level, but confirms precedence in resolution order)', () => {
    const result = resolveBillSyncMode({ ...NO_FLAGS, full: true }, watermark);
    expect(result).toEqual({ ok: true, value: { kind: 'full', origin: 'flag' } });
  });

  it('--bill overrides --full', () => {
    const result = resolveBillSyncMode({ ...NO_FLAGS, full: true, bill: ['HB 1065'] }, watermark);
    expect(result).toEqual({ ok: true, value: { kind: 'identifiers', identifiers: ['HB 1065'] } });
  });

  it('--from-bulk overrides everything else', () => {
    const result = resolveBillSyncMode(
      { ...NO_FLAGS, full: true, bill: ['HB 1065'], fromBulk: '/tmp/in_2026.zip' },
      watermark,
    );
    expect(result).toEqual({
      ok: true,
      value: { kind: 'bulk', source: { kind: 'path', path: '/tmp/in_2026.zip' } },
    });
  });

  it('an invalid --since value produces InvalidIngestOptionsError, not a thrown exception', () => {
    const result = resolveBillSyncMode({ ...NO_FLAGS, since: 'garbage' }, watermark);
    expect(result.ok).toBe(false);
  });
});
