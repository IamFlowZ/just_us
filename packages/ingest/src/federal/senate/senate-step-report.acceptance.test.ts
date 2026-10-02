/**
 * M1-08 AC8 (tester): how Senate and crosswalk reports become `FederalRunCounts` at the seam, from
 * design §3.4: absent counters 0, `relinked` stays in ingest_runs only, status / since / watermark /
 * error / `failedByKind` / `holdsExpired` survive, and a report with failed items exits 3 (a failed
 * step exits 1). Pure; no database, no network.
 */
import { describe, expect, it } from 'vitest';
import { EMPTY_FEDERAL_RUN_COUNTS } from '../../common/item-results.js';
import type { CrosswalkRunCounts } from '../../crosswalk/legislator-crosswalk.js';
import { exitCodeFor } from '../run-federal-ingest.js';
import type { StepReport } from '../steps/step-runner.js';
import { toFederalStepReport } from './senate-votes-federal-step.js';
import type { SenateVotesRunCounts } from './senate-votes-session.js';

const FEDERAL_COUNTER_KEYS = Object.keys(EMPTY_FEDERAL_RUN_COUNTS).toSorted();

function senateReport(
  overrides: Partial<StepReport<SenateVotesRunCounts>> = {},
  counts: Partial<SenateVotesRunCounts> = {},
): StepReport<SenateVotesRunCounts> {
  return {
    scope: 'senate:votes:119-2',
    status: 'succeeded',
    since: undefined,
    counts: {
      fetched: 256,
      inserted: 250,
      updated: 3,
      unchanged: 2,
      restored: 1,
      removed: 4,
      skipped: 7,
      failed: 0,
      unresolved: 5,
      billsCreated: 40,
      relinked: 9,
      ...counts,
    },
    watermark: new Date('2026-10-01T03:47:06.000Z'),
    error: null,
    ...overrides,
  };
}

describe('toFederalStepReport pads a Senate session report to FederalRunCounts', () => {
  it('carries every counter that exists on both sides, zeroes the federal-only ones, drops relinked', () => {
    const padded = toFederalStepReport(senateReport());
    expect(Object.keys(padded.counts).toSorted()).toEqual(FEDERAL_COUNTER_KEYS);
    expect(padded.counts).toEqual({
      fetched: 256,
      inserted: 250,
      updated: 3,
      unchanged: 2,
      restored: 1,
      removed: 4,
      skipped: 7,
      failed: 0,
      unresolved: 5,
      billsCreated: 40,
      hydrated: 0,
      refreshed: 0,
      fallback: 0,
      deactivated: 0,
      summariesDeferred: 0,
    });
    expect(padded.counts).not.toHaveProperty('relinked');
  });

  it('keeps scope, status, since, watermark and error exactly', () => {
    const since = new Date('2026-09-24T00:00:00.000Z');
    const failed = toFederalStepReport(
      senateReport({
        status: 'failed',
        since,
        watermark: null,
        error: { type: 'SourceDataError', message: 'menu-unavailable', code: 'INGEST_SOURCE_DATA' },
      }),
    );
    expect(failed).toMatchObject({
      scope: 'senate:votes:119-2',
      status: 'failed',
      since,
      watermark: null,
      error: { type: 'SourceDataError', message: 'menu-unavailable', code: 'INGEST_SOURCE_DATA' },
    });
    expect(toFederalStepReport(senateReport()).since).toBeUndefined();
  });

  it('keeps failedByKind and holdsExpired, and writes them only when there is something to say', () => {
    const noisy = toFederalStepReport(
      senateReport(
        {},
        { failed: 2, failedByKind: { 'menu-lost-votes': 1, 'tally-mismatch': 1 }, holdsExpired: 3 },
      ),
    );
    expect(noisy.counts).toMatchObject({
      failed: 2,
      failedByKind: { 'menu-lost-votes': 1, 'tally-mismatch': 1 },
      holdsExpired: 3,
    });
    const quiet = toFederalStepReport(senateReport({}, { holdsExpired: 0 }));
    expect(quiet.counts).not.toHaveProperty('holdsExpired');
    expect(quiet.counts).not.toHaveProperty('failedByKind');
  });

  it('survives junk in the optional keys without inventing counts', () => {
    const counts = {
      ...senateReport().counts,
      failedByKind: { fine: 2, junk: 'two', worse: null },
      holdsExpired: Number.NaN,
      billsCreated: Number.POSITIVE_INFINITY,
    } as unknown as SenateVotesRunCounts;
    const padded = toFederalStepReport({ ...senateReport(), counts });
    expect(padded.counts.failedByKind).toEqual({ fine: 2 });
    expect(padded.counts).not.toHaveProperty('holdsExpired');
    expect(padded.counts.billsCreated).toBe(0);
  });

  it('does not mutate its input, and returns a new object', () => {
    const input = senateReport({}, { failed: 1, failedByKind: { 'menu-lost-votes': 1 } });
    const frozen = Object.freeze({ ...input, counts: Object.freeze({ ...input.counts }) });
    const padded = toFederalStepReport(frozen);
    expect(padded).not.toBe(frozen);
    expect(padded.counts).not.toBe(frozen.counts);
    expect(frozen.counts).toHaveProperty('relinked', 9);
  });
});

describe('toFederalStepReport pads a crosswalk report', () => {
  const crosswalk: StepReport<CrosswalkRunCounts> = {
    scope: 'federal:identifiers',
    status: 'succeeded',
    since: undefined,
    counts: {
      fetched: 639,
      inserted: 57,
      updated: 0,
      unchanged: 11,
      restored: 0,
      removed: 0,
      skipped: 2,
      failed: 1,
      failedByKind: { 'identifier-conflict': 1 },
    },
    watermark: null,
    error: null,
  };

  it('keeps the identifier-conflict kind and the conflict count as failed', () => {
    const padded = toFederalStepReport(crosswalk);
    expect(padded.counts).toMatchObject({
      fetched: 639,
      inserted: 57,
      unchanged: 11,
      skipped: 2,
      failed: 1,
      failedByKind: { 'identifier-conflict': 1 },
      hydrated: 0,
      unresolved: 0,
      billsCreated: 0,
    });
    expect(padded.watermark).toBeNull();
  });
});

describe('the padded reports drive ingest federal’s exit code', () => {
  it('a refused menu (one failed item on a succeeded run) exits 3', () => {
    const refused = toFederalStepReport(
      senateReport(
        { since: new Date('2026-10-01T00:00:00.000Z') },
        { failed: 1, failedByKind: { 'menu-lost-votes': 1 } },
      ),
    );
    expect(refused.status).toBe('succeeded');
    expect(exitCodeFor([refused])).toBe(3);
  });

  it('a clean session exits 0 and a failed step exits 1 even beside failed items', () => {
    expect(exitCodeFor([toFederalStepReport(senateReport())])).toBe(0);
    const failedStep = toFederalStepReport(senateReport({ status: 'failed', watermark: null }));
    const refused = toFederalStepReport(senateReport({}, { failed: 1 }));
    expect(exitCodeFor([failedStep, refused])).toBe(1);
  });
});
