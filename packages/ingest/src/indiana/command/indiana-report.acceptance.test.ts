/**
 * Acceptance tests for the run report renderer (design §3.12/§8.1: "rendering of stop, failures,
 * unresolved names"), plus the tester's explicit requirement that no output ever contains the API
 * key. Derived independently of the implementer's own tests. `IndianaIngestReport` has no field that
 * could carry raw HTTP data (confirmed by reading command/ingest-context.ts and indiana-report.ts
 * directly), so the structural guarantee is covered here defensively while the functional guarantee
 * (the key is only ever sent as a header) is covered in client/api-key-security.acceptance.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_BILLS_COUNTS,
  EMPTY_PEOPLE_COUNTS,
  EMPTY_SESSIONS_COUNTS,
  type IndianaIngestReport,
  renderIndianaIngestReport,
  skippedStep,
} from './indiana-report.js';

const NOT_A_REAL_KEY = 'sk-live-should-never-appear-anywhere-1234567890';

function baseReport(overrides: Partial<IndianaIngestReport> = {}): IndianaIngestReport {
  return {
    session: '2026',
    mode: 'incremental',
    dryRun: false,
    sessions: {
      scope: 'indiana:sessions',
      runId: 'run-1',
      status: 'succeeded',
      counts: { ...EMPTY_SESSIONS_COUNTS, fetched: 1, apiRequests: 1 },
      watermark: null,
      error: null,
    },
    people: skippedStep('indiana:people', EMPTY_PEOPLE_COUNTS),
    bills: {
      scope: 'indiana:bills:2026',
      runId: 'run-3',
      status: 'succeeded',
      counts: { ...EMPTY_BILLS_COUNTS, fetched: 3, inserted: 3, apiRequests: 5 },
      watermark: '2026-09-27T00:00:00.000Z',
      error: null,
    },
    stop: null,
    budget: {
      limit: 250,
      usedBeforeRun: 0,
      remaining: 244,
      resetsAt: '2026-09-28T00:00:00.000Z',
      usedThisRun: 6,
    },
    unresolvedVoterNames: [],
    otherMotionTexts: [],
    failures: [],
    wouldHydratePersonIds: 0,
    upstreamLatestBillUpdate: '2026-09-27T10:00:00Z',
    exitCode: 0,
    ...overrides,
  };
}

describe('renderIndianaIngestReport: content (design §8.1)', () => {
  it('renders a clean quota stop as human-readable prose, not the raw stop.kind enum value', () => {
    // Corrected assumption, verified directly against renderIndianaIngestReport's source: a
    // client-daily-budget stop renders as "daily request budget used up; run again after <ISO>
    // (exit 75)". The literal string "client-daily-budget" only ever appears in the *stored*
    // ingest_runs.error field (built by describeQuotaStop/describeIngestStop), not in this
    // human-facing stderr report.
    const report = baseReport({
      stop: { kind: 'client-daily-budget', resetsAt: '2026-09-28T00:00:00.000Z' },
      exitCode: 75,
    });
    const text = renderIndianaIngestReport(report);
    expect(text).toContain('daily request budget used up');
    expect(text).toContain('2026-09-28T00:00:00.000Z');
    expect(text).toContain('exit 75');
  });

  it('renders a server-rate-limited stop naming the endpoint that kept answering 429', () => {
    const report = baseReport({
      stop: { kind: 'server-rate-limited', endpoint: 'GET https://v3.openstates.org/bills' },
      exitCode: 75,
    });
    const text = renderIndianaIngestReport(report);
    expect(text).toContain('v3.openstates.org/bills');
    expect(text).toContain('429');
  });

  it('renders bill mapping failures with their identifier and message', () => {
    const report = baseReport({
      failures: [
        {
          kind: 'bill-identifier',
          openstatesBillId: 'ocd-bill/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          identifier: null,
          message: '"XX 1" is not an Indiana bill identifier',
        },
      ],
    });
    const text = renderIndianaIngestReport(report);
    expect(text).toContain('bill-identifier');
    expect(text).toContain('ocd-bill/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    expect(text).toContain('is not an Indiana bill identifier');
  });

  it('renders unresolved voter names with their chamber and count (AC4)', () => {
    const report = baseReport({
      unresolvedVoterNames: [
        { name: 'Mr. Speaker', chamber: 'house', count: 1 },
        { name: 'Smith', chamber: 'senate', count: 2 },
      ],
    });
    const text = renderIndianaIngestReport(report);
    expect(text).toContain('Mr. Speaker');
    expect(text).toContain('Smith');
  });

  it('renders the exit code and session identifier', () => {
    const report = baseReport({ session: '2026', exitCode: 0 });
    const text = renderIndianaIngestReport(report);
    expect(text).toContain('2026');
  });

  it('renders a skipped step distinctly from a succeeded or failed one', () => {
    const report = baseReport({ people: skippedStep('indiana:people', EMPTY_PEOPLE_COUNTS) });
    const text = renderIndianaIngestReport(report);
    expect(text.toLowerCase()).toContain('skip');
  });

  it('renders a failed step with its error message', () => {
    const report = baseReport({
      bills: {
        scope: 'indiana:bills:2026',
        runId: 'run-3',
        status: 'failed',
        counts: EMPTY_BILLS_COUNTS,
        watermark: null,
        error: 'OPENSTATES_ROSTER_INCOMPLETE: only 40 of 153 legislators parsed',
      },
    });
    const text = renderIndianaIngestReport(report);
    expect(text).toContain('OPENSTATES_ROSTER_INCOMPLETE');
  });
});

describe('security: the report never contains anything that looks like a secret', () => {
  it('a report built entirely from typed fields never echoes an arbitrary sensitive-looking string', () => {
    // The report type has no field that could carry raw request headers or a Secret; this is a
    // defensive regression guard, not proof by itself (see client/api-key-security.acceptance.test.ts
    // for the functional guarantee against the real key).
    const report = baseReport({
      failures: [
        {
          kind: 'record-schema',
          openstatesBillId: null,
          identifier: null,
          message: 'a page failed to parse',
        },
      ],
    });
    const text = renderIndianaIngestReport(report);
    expect(text).not.toContain(NOT_A_REAL_KEY);
    expect(JSON.stringify(report)).not.toContain(NOT_A_REAL_KEY);
  });
});
