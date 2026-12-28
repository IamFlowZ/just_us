import { err, ok } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { QA_CHECK_IDS, type QaCheck } from '../qa/qa-report.js';
import { DIGEST_CAPTURES } from './captures.js';
import {
  type OperatorDigest,
  SECTION_UNAVAILABLE_REASONS,
  unavailableSections,
} from './digest-model.js';
import { toDigestText, toUnitName } from './digest-text.js';
import { DIGEST_LINE_WIDTH, renderOperatorDigest } from './render-operator-digest.js';
import { parseDumps, summarizeAlerts } from './sections/host-captures.js';
import { type IngestScopeRow, summarizeIngestRuns } from './sections/ingest-runs.js';
import { summarizeLookups } from './sections/lookups.js';
import { type PageViewCountRow, summarizePageViews } from './sections/page-views.js';
import { summarizeQa } from './sections/qa.js';
import { summarizeReleases } from './sections/releases.js';
import { FIXTURE_WINDOW, fixtureRecords, readFixture } from './testing/digest-fixtures.js';

const scopeRow = (overrides: Partial<IngestScopeRow> = {}): IngestScopeRow => ({
  source: 'congress_gov',
  scope: 'federal:bills:119',
  succeeded: 167,
  failed: 1,
  running: 0,
  inserted: 14,
  updated: 1_402,
  failed_items: 2,
  last_succeeded_at: '2026-12-28T11:19:00.000Z',
  ...overrides,
});
const pageRow = (overrides: Partial<PageViewCountRow>): PageViewCountRow => ({
  page_type: 'home',
  page_path: '/',
  status_class: '2xx',
  referrer_host: '',
  view_count: 120,
  ...overrides,
});
const CHECKS: readonly QaCheck[] = [
  { id: 'latest-runs-succeeded', status: 'pass', observed: '9 of 9', expectation: 'all' },
  {
    id: 'indiana-digest-coverage',
    status: 'warn',
    observed: '84.1% (1,204 of 1,432 bills)',
    expectation: '≥ 85.0%',
  },
];

async function fixtureDigest(): Promise<OperatorDigest> {
  return {
    window: FIXTURE_WINDOW,
    lookups: ok(
      summarizeLookups(
        await fixtureRecords(DIGEST_CAPTURES.lookups),
        await fixtureRecords(DIGEST_CAPTURES.synthetic),
        FIXTURE_WINDOW,
      ),
    ),
    pageViews: ok(
      summarizePageViews(
        {
          coverage: {
            days_with_data: 6,
            last_day_ever: '2026-12-26',
            last_day_before_end: '2026-12-26',
            is_sunday_folded: false,
          },
          counts: [
            pageRow({}),
            pageRow({ view_count: 14, referrer_host: 'www.example.org' }),
            pageRow({ page_type: 'bill', page_path: '/bills/us/119/hr/1', view_count: 9 }),
            pageRow({ page_type: 'bill', page_path: '/bills/us/119/hr/2', view_count: 5 }),
            pageRow({ page_type: 'other', page_path: '', status_class: '4xx', view_count: 1_033 }),
          ],
        },
        new Set(['/', '/bills/us/119/hr/1']),
        new Set(),
      ),
    ),
    ingest: ok(
      summarizeIngestRuns([
        scopeRow(),
        scopeRow({ source: 'access_log', scope: 'page_views:2026-12-26', succeeded: 1, failed: 0 }),
        scopeRow({ source: 'access_log', scope: 'page_views:2026-12-27', succeeded: 0, failed: 1 }),
      ]),
    ),
    qa: ok(summarizeQa(CHECKS, [])),
    releases: summarizeReleases(
      await fixtureRecords(DIGEST_CAPTURES.releases),
      {
        manifests: [
          {
            releaseName: '20261227T090008Z-6ab14a7',
            builtAt: '2026-12-27T09:00:08.000Z',
            htmlPageCount: 4_612,
          },
        ],
        currentReleaseName: '20261227T090008Z-6ab14a7',
        held: false,
      },
      FIXTURE_WINDOW,
    ),
    dumps: parseDumps(readFixture(DIGEST_CAPTURES.dumps), FIXTURE_WINDOW),
    // A 30 GB disk and swap, as on the box (the recorded container has neither).
    host: ok({
      disk: { totalBytes: 29_000_000_000, availableBytes: 18_200_000_000 },
      memory: { totalBytes: 3_700_000_000, availableBytes: 1_900_000_000 },
      swap: { totalBytes: 2_000_000_000, usedBytes: 96_000_000 },
    }),
    alerts: ok(
      summarizeAlerts(
        await fixtureRecords(DIGEST_CAPTURES.alerts),
        readFixture(DIGEST_CAPTURES.failedUnits),
        FIXTURE_WINDOW,
      ),
    ),
  };
}

const HEADINGS = [
  'LOOKUPS',
  'PAGES',
  'INGEST RUNS',
  'QA (run now)',
  'RELEASES',
  'DUMPS',
  'BOX (right now)',
  'ALERTS SINCE THE LAST DIGEST (Mon Dec 21 07:00)',
];
const headingsOf = (body: string): readonly string[] =>
  body
    .split('\n')
    .filter((line, index, lines) => index > 0 && lines[index - 1] === '' && line !== '');

function expectPlainText(body: string): void {
  expect(body).toMatch(/^[ -~\n]+$/);
  expect(body.endsWith('\n')).toBe(true);
  for (const line of body.split('\n')) {
    expect(line.length, line).toBeLessThanOrEqual(DIGEST_LINE_WIDTH);
    expect(line).toBe(line.trimEnd());
  }
}

describe('renderOperatorDigest', () => {
  it('prints the whole digest', async () => {
    const body = renderOperatorDigest(await fixtureDigest());
    expectPlainText(body);
    expect(headingsOf(body)).toEqual(HEADINGS);
    expect(body).toMatchInlineSnapshot(`
      "JUST US, WEEK 2026-W52: MON DEC 21 TO SUN DEC 27, 2026
      Needs a look: 3 alerts, 1 unit failed now, 1 failed ingest run, 1 failed
        page-view fold, Sunday not yet folded, QA 1 warn, 1 failed release
      The week is seven UTC days. Clock times are Indianapolis time.

      LOOKUPS
        Attempted           8
        Matched             3
        No match            3   no-match 2, invalid-address 1
        Failed              1   census-unavailable 1
        Turned away         1   rate-limited 1
        Not counted: 2 requests that were not a submitted form, 3 of our own checks.
        Checks run from a laptop count as visitors.

      PAGES
        148 page views. 6 of 7 days have data; days are UTC.
        Sunday not yet folded: its views are missing or incomplete.
        All requests but assets: 2xx 148, 3xx 0, 4xx 1,033, 5xx 0.
        Includes crawlers and our own checks.
        Top pages
              134  /
                9  /bills/us/119/hr/1
                5  (other pages)
        From other websites (sent by browsers, can be faked)
               14  www.example.org
              134  (no website given)

      INGEST RUNS
        scope                           ok  failed  running  inserted   updated
        federal:bills:119              167       1        0        14     1,402
          last success Mon Dec 28 06:19; 2 failed items
        page-view folds: 1 succeeded, 1 failed
        Details: sudo just-us-logs --unit ingest-federal --since -7d

      QA (run now)
        warn  indiana-digest-coverage
              84.1% (1,204 of 1,432 bills) (observed); >= 85.0% (expected)
        pass  latest-runs-succeeded

      RELEASES
        Built 2, failed 1.
        Current: 20261227T090008Z-6ab14a7, 4,612 pages
          built Sun Dec 27 04:00

      DUMPS
        7 of 7 nights.
        Newest Mon Dec 28 03:15, 13.6 MB (the week's first: 13.4 MB).

      BOX (right now)
        Disk     18.2 GB free of 29.0 GB
        Memory   1.9 GB available of 3.7 GB; swap 96.0 MB used of 2.0 GB

      ALERTS SINCE THE LAST DIGEST (Mon Dec 21 07:00)
        1x just-us-site-release.service, last Thu Dec 24 04:03
            just-us-site-release.service failed (exit-code 1); see just-us-logs --unit
            site-release
        2x just-us-ingest-federal.service, last Wed Dec 23 18:18
            just-us-ingest-federal.service failed (timeout 15); see just-us-logs
            --unit ingest-federal
        Units in a failed state now:
          just-us-ingest-federal.service
      "
    `);
  });

  it('warns when the alert cursor was reset', async () => {
    const digest = await fixtureDigest();
    const body = renderOperatorDigest({
      ...digest,
      window: { ...digest.window, alertCursorWasReset: true },
    });
    expectPlainText(body);
    expect(body).toContain('\nWarning: the previous digest was stamped later than now');
    expect(renderOperatorDigest(digest)).not.toContain('Warning:');
  });

  it('says so when nothing needs a look', async () => {
    const digest = await fixtureDigest();
    const quiet: OperatorDigest = {
      ...digest,
      pageViews: ok({ kind: 'no-data' }),
      ingest: ok(summarizeIngestRuns([])),
      qa: ok(
        summarizeQa(
          CHECKS.filter(({ status }) => status === 'pass'),
          [],
        ),
      ),
      releases: ok({ built: 1, failed: 0, current: null, held: false }),
      alerts: ok({ alerts: [], failedUnitsNow: [] }),
    };
    const body = renderOperatorDigest(quiet);
    expect(body).toContain('\nNeeds a look: nothing\n');
    expect(body).toContain('PAGES\n  No page-view data yet.\n');
    expect(body).toContain('  No ingest run started this week.\n');
    expect(body).toContain('  No unit failed.\n  Units in a failed state now: none\n');
    expect(body).not.toContain('Sunday not yet folded');
  });

  it('names the last day when the fold stopped before the week', async () => {
    const body = renderOperatorDigest({
      ...(await fixtureDigest()),
      pageViews: ok({ kind: 'nothing-this-week', lastDay: '2026-12-18', isSundayFolded: false }),
    });
    expect(body).toContain('No page views recorded this week.');
    expect(body).toContain('Last earlier day with data: 2026-12-18. Days are UTC.');
    expect(body).toContain('Sunday not yet folded');
  });

  it.each(SECTION_UNAVAILABLE_REASONS)('keeps every heading when all is %s', (reason) => {
    const nothing: OperatorDigest = {
      window: FIXTURE_WINDOW,
      lookups: err(reason),
      pageViews: err(reason),
      ingest: err(reason),
      qa: err(reason),
      releases: err(reason),
      dumps: err(reason),
      host: err(reason),
      alerts: err(reason),
    };
    const body = renderOperatorDigest(nothing);
    expectPlainText(body);
    expect(headingsOf(body)).toEqual(HEADINGS);
    expect(body.match(/^ {2}Not available: /gm)).toHaveLength(8);
    expect(body).toContain('Needs a look: 8 sections not available');
    expect(unavailableSections(nothing)).toHaveLength(8);
  });

  it('stays within 80 columns with the longest values everywhere', () => {
    const huge = 999_999_999;
    const longText = toDigestText('w'.repeat(200), 200);
    const longPath = `/${'a'.repeat(119)}`;
    const body = renderOperatorDigest({
      window: FIXTURE_WINDOW,
      lookups: ok({
        attempted: huge,
        byGroup: { matched: huge, noMatch: huge, failed: huge, turnedAway: huge },
        outcomes: [
          { outcome: 'layer-missing', count: huge },
          { outcome: 'placeholder-district', count: huge },
          { outcome: 'census-unavailable', count: huge },
          { outcome: 'census-contract-violation', count: huge },
          { outcome: 'district-reference', count: huge },
        ],
        notAttempts: huge,
        unrecognised: huge,
        synthetic: huge,
      }),
      pageViews: ok(
        summarizePageViews(
          {
            coverage: {
              days_with_data: 7,
              last_day_ever: '2026-12-27',
              last_day_before_end: '2026-12-27',
              is_sunday_folded: false,
            },
            counts: [
              pageRow({
                page_path: longPath,
                referrer_host: `${'a'.repeat(28)}.${'b'.repeat(28)}.cc`,
                view_count: huge,
              }),
            ],
          },
          new Set([longPath]),
          new Set(),
        ),
      ),
      ingest: ok(
        summarizeIngestRuns(
          Array.from({ length: 60 }, () =>
            scopeRow({
              scope: 'x'.repeat(90),
              succeeded: 99_999,
              failed: 99_999,
              running: 99_999,
              inserted: 99_999_999,
              updated: 99_999_999,
              failed_items: huge,
            }),
          ),
        ),
      ),
      qa: ok(
        summarizeQa(
          QA_CHECK_IDS.map((id) => ({
            id,
            status: 'fail',
            observed: 'w'.repeat(300),
            expectation: 'some words '.repeat(30),
          })),
          Array.from({ length: 9 }, () => ({
            id: '3f2b8c1e-9d4a-4c7b-8e21-5a6d7c8b9f01',
            source: 'congress_gov' as const,
            status: 'failed' as const,
          })),
        ),
      ),
      releases: ok({ built: huge, failed: huge, current: null, held: true }),
      dumps: ok({
        inWindow: 0,
        newest: { at: FIXTURE_WINDOW.startAt, bytes: 999_999_999_999 },
        oldestInWindowBytes: 999_999_999_999,
      }),
      host: ok({
        disk: { totalBytes: 9e13, availableBytes: 9e13 },
        memory: { totalBytes: 9e12, availableBytes: 9e12 },
        swap: { totalBytes: 9e12, usedBytes: 9e12 },
      }),
      alerts: ok({
        alerts: Array.from({ length: 30 }, () => ({
          subject: toUnitName(`just-us-${'a'.repeat(90)}.service`, 58),
          summary: longText,
          count: huge,
          lastAt: FIXTURE_WINDOW.startAt,
        })),
        failedUnitsNow: Array.from({ length: 30 }, () => toUnitName('b'.repeat(90), 58)),
      }),
    });
    expectPlainText(body);
    expect(body).toContain('  ... and 20 more');
    expect(body).toContain('  ... and 10 more');
    // MAX_DIGEST_BYTES in deploy/bin/just-us-digest.
    expect(body.length).toBeLessThan(65_536);
  });
});
