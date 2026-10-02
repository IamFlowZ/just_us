import { describe, expect, it } from 'vitest';
import { EMPTY_FEDERAL_RUN_COUNTS } from '../../common/item-results.js';
import type { CrosswalkRunCounts } from '../../crosswalk/legislator-crosswalk.js';
import type { StepReport } from '../steps/step-runner.js';
import { toFederalStepReport } from './senate-votes-federal-step.js';
import type { SenateVotesRunCounts } from './senate-votes-session.js';

const SESSION_COUNTS: SenateVotesRunCounts = {
  fetched: 8,
  inserted: 6,
  updated: 1,
  unchanged: 1,
  restored: 2,
  removed: 3,
  skipped: 4,
  failed: 2,
  unresolved: 1,
  billsCreated: 5,
  relinked: 9,
  failedByKind: { 'menu-lost-votes': 1, 'tally-mismatch': 1 },
  holdsExpired: 1,
};

function sessionReport(
  overrides: Partial<StepReport<SenateVotesRunCounts>> = {},
): StepReport<SenateVotesRunCounts> {
  return {
    scope: 'senate:votes:119-2',
    status: 'succeeded',
    since: new Date('2026-09-23T19:16:59Z'),
    counts: SESSION_COUNTS,
    watermark: new Date('2026-09-24T19:16:59Z'),
    error: null,
    ...overrides,
  };
}

describe('toFederalStepReport', () => {
  it('pads the counts to FederalRunCounts, carries unresolved and billsCreated, and drops relinked', () => {
    const report = toFederalStepReport(sessionReport());
    expect(report.counts).toEqual({
      ...EMPTY_FEDERAL_RUN_COUNTS,
      fetched: 8,
      inserted: 6,
      updated: 1,
      unchanged: 1,
      restored: 2,
      removed: 3,
      skipped: 4,
      failed: 2,
      unresolved: 1,
      billsCreated: 5,
      failedByKind: { 'menu-lost-votes': 1, 'tally-mismatch': 1 },
      holdsExpired: 1,
    });
    expect(report.counts).not.toHaveProperty('relinked');
  });

  it('keeps scope, status, since, watermark and error', () => {
    const error = {
      type: 'SourceUnavailableError',
      message: 'down',
      code: 'INGEST_SOURCE_UNAVAILABLE',
    };
    const report = toFederalStepReport(
      sessionReport({ status: 'failed', since: undefined, watermark: null, error }),
    );
    expect(report).toMatchObject({
      scope: 'senate:votes:119-2',
      status: 'failed',
      since: undefined,
      watermark: null,
      error,
    });
  });

  it('pads a crosswalk report, keeping its identifier-conflict kind', () => {
    const counts: CrosswalkRunCounts = {
      fetched: 17,
      inserted: 16,
      updated: 0,
      unchanged: 3,
      restored: 0,
      removed: 0,
      skipped: 0,
      failed: 1,
      failedByKind: { 'identifier-conflict': 1 },
    };
    const report = toFederalStepReport({
      scope: 'federal:identifiers',
      status: 'succeeded',
      since: undefined,
      counts,
      watermark: null,
      error: null,
    });
    expect(report.counts).toEqual({
      ...EMPTY_FEDERAL_RUN_COUNTS,
      fetched: 17,
      inserted: 16,
      unchanged: 3,
      failed: 1,
      failedByKind: { 'identifier-conflict': 1 },
    });
  });

  it('omits the optional keys when absent or zero, so a clean report keeps the M1-04 shape', () => {
    const { failedByKind: _kinds, holdsExpired: _holds, ...clean } = SESSION_COUNTS;
    const report = toFederalStepReport(sessionReport({ counts: { ...clean, failed: 0 } }));
    expect(report.counts).not.toHaveProperty('failedByKind');
    expect(report.counts).not.toHaveProperty('holdsExpired');
    expect(Object.keys(report.counts).toSorted()).toEqual(
      Object.keys(EMPTY_FEDERAL_RUN_COUNTS).toSorted(),
    );
  });
});
