import { describe, expect, it } from 'vitest';
import { evaluateQaChecks, type QaReportSections } from './evaluate-qa-checks.js';
import type { QaCheck } from './qa-report.js';
import { renderQaReport } from './render-qa-report.js';
import {
  type QaRunRow,
  type SourceUpdateIndex,
  summarizeScopeRuns,
} from './sections/ingest-runs.js';
import { healthySections } from './testing/qa-report-builders.js';
import { type ExpiredHoldRun, unresolvedExpiredHolds } from './unresolved-expired-holds.js';

/**
 * M1-12 AC10 (QA half), from the card: "QA should keep a record (or alert) when a watermark hold
 * expires rather than forgetting after one run". Histories are fed through the real summariser
 * (raw `counts` JSON, as stored) into the real checks and the real report renderer.
 */

const EXPIRY_INSTANT = '2026-09-20T04:00:00.000Z';
const SCOPE = 'senate:votes:119-2';
const NOW = new Date('2026-10-02T00:00:00.000Z');
const INDEX: SourceUpdateIndex = { legislators: new Map(), bills: new Map(), votes: [] };

function row(overrides: Partial<QaRunRow>): QaRunRow {
  return {
    source: 'senate_gov',
    scope: SCOPE,
    status: 'succeeded',
    startedAt: '2026-09-28T00:00:00.000Z',
    finishedAt: '2026-09-28T00:05:00.000Z',
    since: '2026-09-26T00:00:00.000Z',
    watermark: null,
    sourceModifiedAt: null,
    error: null,
    counts: {},
    ...overrides,
  };
}

const expiry = (overrides: Partial<QaRunRow> = {}): QaRunRow =>
  row({
    startedAt: '2026-09-27T00:00:00.000Z',
    counts: { failed: 1, holdsExpired: 1, holdsExpiredOldestAt: EXPIRY_INSTANT },
    ...overrides,
  });

function recordOf(rows: readonly QaRunRow[]) {
  const [summary] = summarizeScopeRuns(rows, NOW, INDEX);
  if (summary === undefined) {
    throw new Error('no summary');
  }
  return summary.unresolvedExpiredHolds;
}

function checkFor(rows: readonly QaRunRow[]): QaCheck {
  const sections: QaReportSections = {
    ...healthySections(),
    runs: summarizeScopeRuns(rows, NOW, INDEX),
  };
  const found = evaluateQaChecks(sections).find((entry) => entry.id === 'expired-watermark-holds');
  if (found === undefined) {
    throw new Error('check missing');
  }
  return found;
}

describe('an expired hold stays on record until a later run re-covers it', () => {
  it('the regression: a clean incremental run after the expiry does not make QA forget it', () => {
    const rows = [expiry(), row({ startedAt: '2026-09-28T00:00:00.000Z' })];
    expect(recordOf(rows)).toEqual({ count: 1, oldestAt: EXPIRY_INSTANT });
    expect(checkFor(rows)).toMatchObject({ status: 'warn' });
    expect(checkFor(rows).observed).toContain(`${SCOPE}: 1 since 2026-09-20`);
  });

  it('stays on record across many later clean runs', () => {
    const later = Array.from({ length: 30 }, (_, day) =>
      row({
        startedAt: new Date(Date.parse('2026-09-28T00:00:00Z') + day * 3_600_000).toISOString(),
      }),
    );
    expect(recordOf([expiry(), ...later])).toEqual({ count: 1, oldestAt: EXPIRY_INSTANT });
  });

  it('a later succeeded full pass (since null) clears it; the check passes', () => {
    const rows = [expiry(), row({ startedAt: '2026-10-01T00:00:00.000Z', since: null })];
    expect(recordOf(rows)).toEqual({ count: 0, oldestAt: null });
    expect(checkFor(rows)).toMatchObject({ status: 'pass', observed: 'none' });
  });

  // Design §12 (2026-11-07) replaced the §3.12 window rule: a window reaching back to the held
  // instant proves nothing (a 304 menu fetches no vote), so no `since` alone ever clears a hold.
  it.each([
    ['since well before the instant', '2026-09-01T00:00:00.000Z'],
    ['since exactly at the instant', EXPIRY_INSTANT],
    ['since one millisecond after the instant', '2026-09-20T04:00:00.001Z'],
    ['since the day after', '2026-09-21T00:00:00.000Z'],
  ])(
    'a later succeeded incremental run with %s and no retried item does not clear it',
    (_label, since) => {
      const rows = [expiry(), row({ startedAt: '2026-10-01T00:00:00.000Z', since })];
      expect(recordOf(rows)).toEqual({ count: 1, oldestAt: EXPIRY_INSTANT });
      const retriedNothing = [
        expiry(),
        row({ startedAt: '2026-10-01T00:00:00.000Z', since, counts: { retriedKeys: [] } }),
      ];
      expect(recordOf(retriedNothing).count).toBe(1);
    },
  );

  it('§12 (b): a later succeeded run that retried the held item clears exactly that hold', () => {
    const keyed = expiry({
      counts: {
        failed: 2,
        holdsExpired: 2,
        holdsExpiredOldestAt: EXPIRY_INSTANT,
        expiredHolds: [
          { key: '119-2-00244', at: '2026-09-24T04:00:00.000Z' },
          { key: '119-2-00241', at: EXPIRY_INSTANT },
        ],
      },
    });
    const retried244 = row({
      startedAt: '2026-10-01T00:00:00.000Z',
      since: '2026-09-30T00:00:00.000Z',
      counts: { retriedKeys: ['119-2-00244'] },
    });
    expect(recordOf([keyed, retried244])).toEqual({ count: 1, oldestAt: EXPIRY_INSTANT });
    const failedRetry = row({
      startedAt: '2026-10-01T00:00:00.000Z',
      status: 'failed',
      counts: { retriedKeys: ['119-2-00241', '119-2-00244'] },
    });
    expect(recordOf([keyed, failedRetry]).count).toBe(2);
    // A `--bill`-style run (no window, but a list of retried items) is not a full pass.
    const partialWithoutWindow = row({
      startedAt: '2026-10-01T00:00:00.000Z',
      since: null,
      counts: { retriedKeys: ['119-2-00241'] },
    });
    expect(recordOf([keyed, partialWithoutWindow])).toEqual({
      count: 1,
      oldestAt: '2026-09-24T04:00:00.000Z',
    });
  });

  it.each(['failed', 'running'] as const)('a %s covering run does not clear it', (status) => {
    const rows = [expiry(), row({ startedAt: '2026-10-01T00:00:00.000Z', since: null, status })];
    expect(recordOf(rows)).toEqual({ count: 1, oldestAt: EXPIRY_INSTANT });
  });

  it('a covering run that started BEFORE the expiry, or at the same instant, does not clear it', () => {
    const before = [expiry(), row({ startedAt: '2026-09-26T00:00:00.000Z', since: null })];
    expect(recordOf(before).count).toBe(1);
    const same = [expiry(), row({ startedAt: expiry().startedAt, since: null })];
    expect(recordOf(same).count).toBe(1);
  });

  it('the expiring run is not its own covering run, even when it was a full pass', () => {
    const fullPassThatExpired = expiry({ since: null });
    expect(recordOf([fullPassThatExpired]).count).toBe(1);
  });

  it('two expiries, one covered: only the other remains, with its own count and instant', () => {
    const older = expiry({
      startedAt: '2026-09-10T00:00:00.000Z',
      counts: { holdsExpired: 2, holdsExpiredOldestAt: '2026-09-01T04:00:00.000Z' },
    });
    const newer = expiry({
      startedAt: '2026-09-27T00:00:00.000Z',
      counts: { holdsExpired: 3, holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z' },
    });
    // A full pass after the older expiry (09-10) covers it (§12 (a); a window alone no longer would).
    const coversOlder = row({
      startedAt: '2026-09-15T00:00:00.000Z',
      since: null,
    });
    const result = recordOf([older, newer, coversOlder]);
    // coversOlder started 09-15, before the newer expiry (09-27), so the newer one remains.
    expect(result).toEqual({ count: 3, oldestAt: '2026-09-20T04:00:00.000Z' });
    // With since 09-10 (after the older instant) nothing covers either expiry.
    const noCover = row({
      startedAt: '2026-09-15T00:00:00.000Z',
      since: '2026-09-10T00:00:00.000Z',
    });
    expect(recordOf([older, newer, noCover])).toEqual({
      count: 5,
      oldestAt: '2026-09-01T04:00:00.000Z',
    });
  });

  it('the oldest instant is the minimum over the runs still on record, whatever the order of the rows', () => {
    const rows = [
      expiry({
        startedAt: '2026-09-27T00:00:00.000Z',
        counts: { holdsExpired: 1, holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z' },
      }),
      expiry({
        startedAt: '2026-09-28T00:00:00.000Z',
        counts: { holdsExpired: 1, holdsExpiredOldestAt: '2026-09-11T04:00:00.000Z' },
      }),
      expiry({
        startedAt: '2026-09-29T00:00:00.000Z',
        counts: { holdsExpired: 4, holdsExpiredOldestAt: '2026-09-25T04:00:00.000Z' },
      }),
    ];
    const expected = { count: 6, oldestAt: '2026-09-11T04:00:00.000Z' };
    expect(recordOf(rows)).toEqual(expected);
    expect(recordOf([...rows].reverse())).toEqual(expected);
    expect(recordOf([rows[1] as QaRunRow, rows[2] as QaRunRow, rows[0] as QaRunRow])).toEqual(
      expected,
    );
  });

  it('a legacy row (no instant) is cleared only by a full pass, never by an incremental run', () => {
    const legacy = expiry({ counts: { failed: 1, holdsExpired: 1 } });
    const incremental = row({
      startedAt: '2026-10-01T00:00:00.000Z',
      since: '2000-01-01T00:00:00.000Z',
    });
    expect(recordOf([legacy, incremental])).toEqual({ count: 1, oldestAt: null });
    expect(checkFor([legacy, incremental]).observed).toContain(`${SCOPE}: 1 — `);
    const full = row({ startedAt: '2026-10-02T00:00:00.000Z', since: null });
    expect(recordOf([legacy, incremental, full]).count).toBe(0);
  });

  it('a malformed instant in the stored counts reads as a legacy row (never throws, never invents a date)', () => {
    const rows = [
      expiry({ counts: { holdsExpired: 1, holdsExpiredOldestAt: 'not a date' } }),
      row({ startedAt: '2026-10-01T00:00:00.000Z', since: '2000-01-01T00:00:00.000Z' }),
    ];
    expect(recordOf(rows)).toEqual({ count: 1, oldestAt: null });
  });

  it('malformed counts (strings, negatives, nulls) read as no expiry', () => {
    for (const counts of [
      { holdsExpired: 'many' },
      { holdsExpired: -3 },
      { holdsExpired: null },
      null,
      'x',
      [],
    ]) {
      expect(recordOf([expiry({ counts })]).count).toBe(0);
    }
  });

  it('a malformed `since` on a later run does not clear anything', () => {
    const rows = [expiry(), row({ startedAt: '2026-10-01T00:00:00.000Z', since: 'garbage' })];
    expect(recordOf(rows).count).toBe(1);
  });

  it("records are per scope: another scope's full pass does not clear this one", () => {
    const other = row({
      scope: 'senate:votes:119-1',
      startedAt: '2026-10-01T00:00:00.000Z',
      since: null,
    });
    const summaries = summarizeScopeRuns([expiry(), other], NOW, INDEX);
    const mine = summaries.find((summary) => summary.scope === SCOPE);
    const theirs = summaries.find((summary) => summary.scope === 'senate:votes:119-1');
    expect(mine?.unresolvedExpiredHolds.count).toBe(1);
    expect(theirs?.unresolvedExpiredHolds.count).toBe(0);
  });

  it('the pure function agrees with the summariser on an empty history and on a history with no expiry', () => {
    expect(unresolvedExpiredHolds([])).toEqual({ count: 0, oldestAt: null });
    const clean: ExpiredHoldRun = {
      status: 'succeeded',
      startedAt: '2026-10-01T00:00:00.000Z',
      since: null,
      holdsExpired: 0,
      holdsExpiredOldestAt: null,
    };
    expect(unresolvedExpiredHolds([clean, clean])).toEqual({ count: 0, oldestAt: null });
  });

  it('copes with a long history (1,000 runs) without surprises', () => {
    const runs: ExpiredHoldRun[] = Array.from({ length: 1_000 }, (_, index) => ({
      status: 'succeeded',
      startedAt: new Date(Date.parse('2026-01-01T00:00:00Z') + index * 3_600_000).toISOString(),
      since: '2026-12-31T00:00:00.000Z',
      holdsExpired: index === 10 ? 2 : 0,
      holdsExpiredOldestAt: index === 10 ? EXPIRY_INSTANT : null,
    }));
    expect(unresolvedExpiredHolds(runs)).toEqual({ count: 2, oldestAt: EXPIRY_INSTANT });
  });
});

describe('rendering per scope', () => {
  it('the report lists every scope with its own unresolved count and oldest instant, and the check names each scope', () => {
    const rows = [
      expiry(),
      row({ startedAt: '2026-09-28T00:00:00.000Z' }),
      row({
        source: 'openstates',
        scope: 'indiana:bills:2026',
        startedAt: '2026-09-27T00:00:00.000Z',
        counts: { holdsExpired: 2, holdsExpiredOldestAt: '2026-09-15T05:00:00.000Z' },
      }),
      row({
        source: 'congress_gov',
        scope: 'federal:bills:119',
        startedAt: '2026-09-27T00:00:00.000Z',
      }),
    ];
    const sections: QaReportSections = {
      ...healthySections(),
      runs: summarizeScopeRuns(rows, NOW, INDEX),
    };
    const checks = evaluateQaChecks(sections);
    const text = renderQaReport({ ...sections, checks });
    expect(text).toContain('expired holds on record 1 since 2026-09-20T04:00:00.000Z');
    expect(text).toContain('expired holds on record 2 since 2026-09-15T05:00:00.000Z');
    expect(text).toMatch(/federal:bills:119[\s\S]*expired holds on record 0/);
    const check = checks.find((entry) => entry.id === 'expired-watermark-holds');
    expect(check?.status).toBe('warn');
    expect(check?.observed).toContain(`${SCOPE}: 1 since 2026-09-20`);
    expect(check?.observed).toContain('indiana:bills:2026: 2 since 2026-09-15');
    expect(check?.observed).not.toContain('federal:bills:119');
  });

  it('a clean history renders "expired holds on record 0" and passes', () => {
    const rows = [row({})];
    const sections: QaReportSections = {
      ...healthySections(),
      runs: summarizeScopeRuns(rows, NOW, INDEX),
    };
    const checks = evaluateQaChecks(sections);
    expect(renderQaReport({ ...sections, checks })).toContain('expired holds on record 0;');
    expect(checks.find((entry) => entry.id === 'expired-watermark-holds')?.status).toBe('pass');
  });
});
