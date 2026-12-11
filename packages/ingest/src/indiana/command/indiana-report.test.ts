import { describe, expect, it } from 'vitest';
import {
  EMPTY_BILLS_COUNTS,
  EMPTY_PEOPLE_COUNTS,
  EMPTY_SESSIONS_COUNTS,
  type IndianaIngestReport,
  renderIndianaIngestReport,
  skippedStep,
} from './indiana-report.js';

const RESETS_AT = '2026-09-28T00:00:00.000Z';

function stoppedReport(overrides: Partial<IndianaIngestReport> = {}): IndianaIngestReport {
  return {
    session: '2026',
    mode: 'incremental',
    dryRun: false,
    sessions: {
      scope: 'indiana:sessions',
      runId: 'run-1',
      status: 'succeeded',
      counts: { ...EMPTY_SESSIONS_COUNTS, fetched: 20, unchanged: 20, apiRequests: 1 },
      watermark: null,
      error: null,
    },
    people: {
      scope: 'indiana:people',
      runId: 'run-2',
      status: 'succeeded',
      counts: { ...EMPTY_PEOPLE_COUNTS, fetched: 153, skipped: 3, unchanged: 150, apiRequests: 4 },
      watermark: '2026-02-13T12:42:51.247Z',
      error: null,
    },
    bills: {
      scope: 'indiana:bills:2026',
      runId: 'run-3',
      status: 'stopped',
      counts: { ...EMPTY_BILLS_COUNTS, fetched: 40, inserted: 2, updated: 38, apiRequests: 2 },
      watermark: null,
      error: `OPENSTATES_QUOTA_STOP: client-daily-budget; resets at ${RESETS_AT}`,
    },
    stop: { kind: 'client-daily-budget', resetsAt: RESETS_AT },
    budget: { limit: 250, usedBeforeRun: 243, remaining: 7, resetsAt: RESETS_AT, usedThisRun: 7 },
    unresolvedVoterNames: [
      { name: 'Mr. Speaker', chamber: 'house', count: 3 },
      { name: 'Walker', chamber: 'senate', count: 1 },
    ],
    otherMotionTexts: [{ text: 'Committee', count: 1 }],
    failures: [
      {
        kind: 'bill-identifier',
        openstatesBillId: 'ocd-bill/00000000-0000-0000-0000-000000000000',
        identifier: 'XB 1',
        message: '"XB 1" is not an Indiana bill identifier',
      },
    ],
    wouldHydratePersonIds: 0,
    upstreamLatestBillUpdate: '2026-09-27T11:18:12.588913+00:00',
    exitCode: 75,
    ...overrides,
  };
}

describe('renderIndianaIngestReport', () => {
  it('leads with session, mode and exit code, then one line per step with non-zero counts only', () => {
    const lines = renderIndianaIngestReport(stoppedReport()).split('\n');
    expect(lines[0]).toBe('ingest indiana: session 2026, mode incremental, exit 75');
    expect(lines[1]).toBe(
      '  sessions  succeeded indiana:sessions: fetched 20, unchanged 20, apiRequests 1',
    );
    expect(lines[2]).toBe(
      '  people    succeeded indiana:people: fetched 153, unchanged 150, skipped 3, apiRequests 4; watermark 2026-02-13T12:42:51.247Z',
    );
    expect(lines[3]).toBe(
      '  bills     stopped   indiana:bills:2026: fetched 40, inserted 2, updated 38, apiRequests 2',
    );
    expect(lines[4]).toBe(`    OPENSTATES_QUOTA_STOP: client-daily-budget; resets at ${RESETS_AT}`);
    expect(lines.join('\n')).not.toMatch(/\b(removed|restored|failed) 0\b/);
  });

  it('explains the quota stop and the budget, and lists unresolved voters, other motions and failures', () => {
    const text = renderIndianaIngestReport(stoppedReport());
    expect(text).toContain(
      `  budget    7 Open States requests this run; 243 earlier today of 250; resets ${RESETS_AT}`,
    );
    expect(text).toContain('  upstream  latest_bill_update 2026-09-27T11:18:12.588913+00:00');
    expect(text).toContain(
      `  STOPPED   daily request budget used up; run again after ${RESETS_AT} (exit 75)`,
    );
    expect(text).toContain('  unresolved voters: Mr. Speaker (house) ×3, Walker (senate) ×1');
    expect(text).toContain(`  motion kind 'other': "Committee" ×1`);
    expect(text).toContain(
      '  failed    XB 1: bill-identifier: "XB 1" is not an Indiana bill identifier',
    );
  });

  it('names the server-side 429 stop and the endpoint', () => {
    const endpoint = 'GET https://v3.openstates.org/bills?session=2026&page=9';
    const text = renderIndianaIngestReport(
      stoppedReport({ stop: { kind: 'server-daily-quota', endpoint } }),
    );
    expect(text).toContain(
      `  STOPPED   Open States still answered 429 on ${endpoint} after a minute's wait: the daily quota is probably spent (or another process uses the key); run again after ${RESETS_AT} (exit 75)`,
    );
  });

  it('marks a dry run and reports the former members it would have hydrated', () => {
    const text = renderIndianaIngestReport(
      stoppedReport({
        dryRun: true,
        stop: null,
        exitCode: 0,
        failures: [],
        unresolvedVoterNames: [],
        otherMotionTexts: [],
        wouldHydratePersonIds: 1,
        bills: skippedStep('indiana:bills:2026', EMPTY_BILLS_COUNTS),
      }),
    );
    const lines = text.split('\n');
    expect(lines[0]).toBe(
      'ingest indiana (dry run: nothing written): session 2026, mode incremental, exit 0',
    );
    expect(lines[3]).toBe('  bills     skipped   indiana:bills:2026');
    expect(text).toContain('  hydrate   1 former members would be fetched by id');
    expect(text).not.toContain('STOPPED');
    expect(text).not.toContain('unresolved voters');
    expect(text).not.toContain('failed    ');
  });

  it('prints placeholders when no session or mode was reached', () => {
    const text = renderIndianaIngestReport(
      stoppedReport({ session: null, mode: null, upstreamLatestBillUpdate: null }),
    );
    expect(text.split('\n')[0]).toBe('ingest indiana: session (none), mode (none), exit 75');
    expect(text).not.toContain('upstream');
  });
});
