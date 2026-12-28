/**
 * The digest never holds an address, an IP, a ZIP code, an e-mail address or a key (M2-26 AC 2). Every
 * free-text input gets every planted value; the comparison ignores case and separators, so a half-redacted
 * value fails too. All planted values are invented.
 */
import { ok } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import type { QaCheck } from '../qa/qa-report.js';
import { DIGEST_CAPTURES } from './captures.js';
import type { OperatorDigest } from './digest-model.js';
import { renderOperatorDigest } from './render-operator-digest.js';
import { parseDumps, parseHost, summarizeAlerts } from './sections/host-captures.js';
import { summarizeIngestRuns } from './sections/ingest-runs.js';
import { summarizeLookups } from './sections/lookups.js';
import { type PageViewCountRow, summarizePageViews } from './sections/page-views.js';
import { summarizeQa } from './sections/qa.js';
import { summarizeReleases } from './sections/releases.js';
import { FIXTURE_WINDOW, readFixture } from './testing/digest-fixtures.js';

const FAKE_KEY = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7d';
const ADDRESS = '1 Nonexistent Fixture Way, Nowhere, IN 46999';
const PLANTED: readonly string[] = [
  '203.0.113.7',
  '203.0.113.7:443',
  '2001:db8::7',
  '[2001:db8::7]:443',
  `api_key=${FAKE_KEY}`,
  `X-API-KEY: ${FAKE_KEY}`,
  `postgres://someone:${FAKE_KEY}@db.example.com/x`,
  `1 Nonexistent Fixture W\u0430y`,
  FAKE_KEY,
  'zip=46999',
  'IN 46999',
  '46999-1234',
  'someone@example.com',
  ADDRESS,
  ADDRESS.toLowerCase(),
  encodeURIComponent(ADDRESS),
  ADDRESS.replaceAll(' ', '+'),
  '1-nonexistent-fixture-way-nowhere-in-46999',
];
/** What must not be left of any of them, lower-case and without separators. */
const FORBIDDEN = [
  '2030113',
  '2001db8',
  FAKE_KEY.toLowerCase(),
  '46999',
  'someone',
  'nonexistent',
  'fixtureway',
];
const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

const AT = new Date('2026-12-23T12:00:00.000Z');
const pageRow = (overrides: Partial<PageViewCountRow>): PageViewCountRow => ({
  page_type: 'bill',
  page_path: '/',
  status_class: '2xx',
  referrer_host: '',
  view_count: 100,
  ...overrides,
});
const check = (observed: string, expectation: string): QaCheck => ({
  id: 'failed-items',
  status: 'fail',
  observed,
  expectation,
});

/** A digest with `text` in every free-text input, beside values that must survive. */
function digestHolding(text: string): OperatorDigest {
  const releases = summarizeReleases(
    [{ at: AT, record: { msg: 'site release finished', decision: 'build', releaseName: text } }],
    {
      manifests: [{ releaseName: text, builtAt: AT.toISOString(), htmlPageCount: 1 }],
      currentReleaseName: text,
      held: false,
    },
    FIXTURE_WINDOW,
  );
  return {
    window: FIXTURE_WINDOW,
    lookups: ok(
      summarizeLookups(
        [{ at: AT, record: { msg: 'address lookup request finished', outcome: text, err: text } }],
        [],
        FIXTURE_WINDOW,
      ),
    ),
    pageViews: ok(
      summarizePageViews(
        {
          coverage: {
            days_with_data: 7,
            last_day_ever: '2026-12-27',
            last_day_before_end: '2026-12-27',
            is_sunday_folded: true,
          },
          counts: [
            pageRow({ page_path: text }),
            pageRow({ page_path: `/${text}` }),
            pageRow({ page_path: '/bills/us/119/hr/10545', view_count: 1 }),
            pageRow({ referrer_host: text }),
            pageRow({ referrer_host: `${text}.example.com` }),
            pageRow({ referrer_host: 'news.example.com' }),
          ],
        },
        new Set(['/', '/bills/us/119/hr/10545']),
        new Set(),
      ),
    ),
    ingest: ok(
      summarizeIngestRuns([
        {
          source: 'manual',
          scope: text,
          succeeded: 0,
          failed: 1,
          running: 0,
          inserted: 0,
          updated: 0,
          failed_items: 0,
          last_succeeded_at: null,
        },
      ]),
    ),
    qa: ok(
      summarizeQa(
        [
          check(`${text} at 03:15:11`, text),
          check(`see /bills/us/119/hr/10545 and ${text}.`, `(${text})`),
        ],
        [],
      ),
    ),
    releases,
    dumps: parseDumps(
      JSON.stringify([{ key: `${text}.dump`, size: 1, lastModified: AT.toISOString() }]),
      FIXTURE_WINDOW,
    ),
    host: parseHost(readFixture(DIGEST_CAPTURES.disk), readFixture(DIGEST_CAPTURES.memory)),
    alerts: ok(
      summarizeAlerts(
        [
          {
            at: AT,
            record: {
              msg: 'operational event',
              operationalEvent: { subject: text, summary: `failed: ${text}; see the log` },
            },
          },
        ],
        `${text} loaded failed failed ${text}\njust-us-${text}.service loaded failed failed`,
        FIXTURE_WINDOW,
      ),
    ),
  };
}

describe('the rendered digest', () => {
  it.each(PLANTED)('holds nothing of %j', (planted) => {
    const body = renderOperatorDigest(digestHolding(planted));
    // Column breaks must not hide a value from the search, so lines are joined first.
    const squashed = squash(body);
    for (const forbidden of FORBIDDEN) {
      expect(squashed, forbidden).not.toContain(forbidden);
    }
    expect(body).toContain('[removed]');
  });

  it.each(PLANTED)('would show %j without the rules (control)', (planted) => {
    expect(FORBIDDEN.some((forbidden) => squash(planted).includes(forbidden))).toBe(true);
  });

  it('keeps published paths, plain hosts and times (control)', () => {
    const body = renderOperatorDigest(digestHolding('zip=46999'));
    expect(body).toMatch(/^ +1 {2}\/bills\/us\/119\/hr\/10545$/m);
    expect(body).toMatch(/^ +100 {2}news\.example\.com$/m);
    expect(body).toContain('03:15:11');
    expect(body).toContain('see /bills/us/119/hr/10545 and zip=[removed].');
  });
});
