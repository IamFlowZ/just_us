import { describe, expect, it } from 'vitest';
import { InvalidIngestOptionsError } from '../errors.js';
import {
  indianaIngestFlagsSchema,
  parseBillFlags,
  parseBulkSource,
  parseSinceFlag,
  resolveBillSyncMode,
  validateIndianaIngestFlags,
} from './indiana-options.js';

const BULK_URL = 'https://data.openstates.org/csv/latest/IN_2026_csv_6NbxAowVmkzOZ0o9AzbUby.zip';

function flags(raw: Record<string, unknown>) {
  return indianaIngestFlagsSchema.parse(raw);
}

describe('validateIndianaIngestFlags', () => {
  it('defaults every switch and accepts one bill selector with --session and --dry-run', () => {
    expect(validateIndianaIngestFlags({})).toEqual({
      ok: true,
      value: { full: false, bill: [], dryRun: false },
    });
    expect(
      validateIndianaIngestFlags({ session: ' 2026 ', since: '2026-09-01', dryRun: true }),
    ).toMatchObject({
      ok: true,
      value: { session: '2026', since: '2026-09-01', dryRun: true },
    });
  });

  it('rejects --since, --full, --from-bulk and --bill together, naming every one chosen', () => {
    const result = validateIndianaIngestFlags({
      since: '2026-09-01',
      full: true,
      fromBulk: BULK_URL,
      bill: ['HB 1001'],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(InvalidIngestOptionsError);
      expect(result.error.problems).toEqual([
        '--since, --full, --from-bulk, --bill are mutually exclusive',
      ]);
    }
    expect(validateIndianaIngestFlags({ full: true, bill: ['SB 164'] }).ok).toBe(false);
  });

  it('checks each flag format before the run starts', () => {
    const since = validateIndianaIngestFlags({ since: '2026-09-01T10:00:00' });
    expect(since.ok ? [] : since.error.problems).toEqual([
      '--since "2026-09-01T10:00:00" must be YYYY-MM-DD or an ISO date-time with an offset',
    ]);
    const bulk = validateIndianaIngestFlags({ fromBulk: 'http://data.openstates.org/x.zip' });
    expect(bulk.ok ? [] : bulk.error.problems).toEqual([
      '--from-bulk URLs must be https://data.openstates.org/…',
    ]);
    const bill = validateIndianaIngestFlags({ bill: ['HB 1001', 'Bill 7'] });
    expect(bill.ok ? [] : bill.error.problems).toEqual([
      '--bill "Bill 7" is not an Indiana bill identifier',
    ]);
    expect(validateIndianaIngestFlags({ session: '' }).ok).toBe(false);
    expect(validateIndianaIngestFlags({ full: 'yes' }).ok).toBe(false);
  });
});

describe('flag parsers', () => {
  it('reads --since as midnight UTC or as an instant with an offset', () => {
    expect(parseSinceFlag('2026-09-01')).toEqual({
      ok: true,
      value: new Date('2026-09-01T00:00:00Z'),
    });
    expect(parseSinceFlag('2026-09-01T10:00:00-04:00')).toEqual({
      ok: true,
      value: new Date('2026-09-01T14:00:00Z'),
    });
    expect(parseSinceFlag('2026-09-01T10:00Z')).toEqual({
      ok: true,
      value: new Date('2026-09-01T10:00:00Z'),
    });
    for (const bad of ['2026-09-01T10:00:00', '2026-02-30', 'yesterday', '']) {
      expect(parseSinceFlag(bad).ok).toBe(false);
    }
  });

  it('takes a local path or an https data.openstates.org URL, nothing else', () => {
    expect(parseBulkSource('/tmp/IN_2026_csv.zip')).toEqual({
      ok: true,
      value: { kind: 'path', path: '/tmp/IN_2026_csv.zip' },
    });
    expect(parseBulkSource('~/Downloads/IN_2026_csv.zip')).toMatchObject({
      value: { kind: 'path' },
    });
    expect(parseBulkSource(BULK_URL)).toEqual({
      ok: true,
      value: { kind: 'url', url: new URL(BULK_URL) },
    });
    expect(parseBulkSource('http://data.openstates.org/csv/latest/x.zip').ok).toBe(false);
    expect(parseBulkSource('https://example.com/IN_2026_csv.zip').ok).toBe(false);
    expect(parseBulkSource('ftp://data.openstates.org/x.zip').ok).toBe(false);
  });

  it('normalises --bill identifiers and drops repeats', () => {
    expect(parseBillFlags(['HB1065', 'hb 1065', 'SB 0164', 'SJR 2'])).toEqual({
      ok: true,
      value: ['HB 1065', 'SB 164', 'SJR 2'],
    });
    expect(parseBillFlags(['HB 1065', 'XB 1']).ok).toBe(false);
  });
});

describe('resolveBillSyncMode', () => {
  it('starts one day before the last watermark, with action_since its Indiana-local date', () => {
    expect(resolveBillSyncMode(flags({}), new Date('2026-09-22T02:30:00Z'))).toEqual({
      ok: true,
      value: {
        kind: 'incremental',
        updatedSince: new Date('2026-09-21T02:30:00Z'),
        // 02:30 UTC on the 21st is still the evening of the 20th in Indianapolis (EDT).
        actionSince: '2026-09-20',
        origin: 'watermark',
      },
    });
  });

  it('uses --since as given, and its Indiana-local date for action_since', () => {
    expect(
      resolveBillSyncMode(flags({ since: '2026-09-21' }), new Date('2026-09-25T00:00:00Z')),
    ).toEqual({
      ok: true,
      value: {
        kind: 'incremental',
        updatedSince: new Date('2026-09-21T00:00:00Z'),
        actionSince: '2026-09-20',
        origin: 'flag',
      },
    });
    expect(resolveBillSyncMode(flags({ since: '2026-01-15T12:00:00-05:00' }), null)).toMatchObject({
      value: { actionSince: '2026-01-15', updatedSince: new Date('2026-01-15T17:00:00Z') },
    });
  });

  it('falls back to a full scan without a watermark, and --full ignores the watermark', () => {
    expect(resolveBillSyncMode(flags({}), null)).toEqual({
      ok: true,
      value: { kind: 'full', origin: 'no-watermark' },
    });
    expect(resolveBillSyncMode(flags({ full: true }), new Date('2026-09-22T00:00:00Z'))).toEqual({
      ok: true,
      value: { kind: 'full', origin: 'flag' },
    });
  });

  it('selects bulk or identifier batches when asked, whatever the watermark', () => {
    expect(resolveBillSyncMode(flags({ fromBulk: BULK_URL }), new Date())).toEqual({
      ok: true,
      value: { kind: 'bulk', source: { kind: 'url', url: new URL(BULK_URL) } },
    });
    expect(resolveBillSyncMode(flags({ bill: ['hb1065', 'SB164'] }), new Date())).toEqual({
      ok: true,
      value: { kind: 'identifiers', identifiers: ['HB 1065', 'SB 164'] },
    });
  });

  it('reports a malformed --since as InvalidIngestOptionsError', () => {
    const result = resolveBillSyncMode(flags({ since: 'last week' }), null);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(InvalidIngestOptionsError);
      expect(result.error.code).toBe('OPENSTATES_INVALID_OPTIONS');
    }
  });
});
