/**
 * M1-08 AC12 / P3 (tester): the Clerk probe after a House list failure stops at the FIRST roll it cannot
 * load, whatever the shape of the failure, and requests nothing past it; only a 404 means "past the
 * newest roll call". Written from the design's description of the probe: stored roll 312, so the probe
 * starts at 313 and the recorded Clerk documents for 313, 314 and 315 exist. Each failure shape below
 * is served at 313 while 314 would load fine, to prove nothing past 313 is requested.
 */
import { votes } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import { houseVotesUrl } from '../congress-gov/congress-gov-urls.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from '../testing/federal-database.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { runHouseVotesStep } from './house-votes-step.js';

const database = useIsolatedTestDatabase();
const PAGE = { offset: 0, limit: 250 };
const LIST_FAILS = [houseVotesUrl(119, 2, PAGE).href, 500] as const;
const ROLL_313 = clerkRollCallUrl(2026, 313).href;

async function arrange(): Promise<void> {
  await seedReferenceData(database.db);
  await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  const sessionId = (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '';
  await database.db.insert(votes).values({
    level: 'federal',
    chamber: 'house',
    source: 'congress_gov',
    sourceId: '119-2-312',
    sessionId,
    rollCallNumber: 312,
    congressSession: 2,
    votedOn: '2026-09-16',
    question: 'On Passage',
    result: 'Passed',
  });
}

function clerkRequests(requested: readonly string[]): readonly string[] {
  return [...new Set(requested.filter((href) => href.startsWith('https://clerk.house.gov/')))];
}

describe('the Clerk probe stops at the first roll it cannot load', () => {
  it.each([
    [
      'an HTML error page served with 200',
      () =>
        new Response('<html><body>Service unavailable</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    ],
    [
      'an empty 200 body',
      () => new Response('', { status: 200, headers: { 'content-type': 'text/xml' } }),
    ],
    [
      'a redirect to an HTML page',
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://clerk.house.gov/error.htm' },
        }),
    ],
    ['a 500', () => new Response('', { status: 500 })],
  ])(
    '%s at roll 313: one failed roll, nothing requested past it, the step failed and holds',
    async (_label, serve) => {
      await arrange();
      const harness = createFederalHarness(database.db, {
        faults: new Map([LIST_FAILS]),
        routes: new Map([[ROLL_313, serve]]),
      });
      const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
      const session2 = reports.find((report) => report.scope === 'federal:votes:119-2');

      expect(session2?.status).toBe('failed');
      expect(session2?.watermark).toBeNull();
      expect(session2?.counts).toMatchObject({ inserted: 0, failed: 1 });
      expect(clerkRequests(harness.replay.requestedUrls)).toEqual([ROLL_313]);
      // Nothing was stored for the probed rolls of session 2 (session 1 loaded its own list).
      const stored = await database.db.select({ sourceId: votes.sourceId }).from(votes);
      expect(
        stored.map((row) => row.sourceId).filter((sourceId) => sourceId.startsWith('119-2-')),
      ).toEqual(['119-2-312']);
    },
  );

  it('a 404 at the very first roll is the normal end: nothing probed past it, nothing failed', async () => {
    await arrange();
    const harness = createFederalHarness(database.db, {
      faults: new Map([LIST_FAILS]),
      routes: new Map([[ROLL_313, () => new Response('', { status: 404 })]]),
    });
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
    const session2 = reports.find((report) => report.scope === 'federal:votes:119-2');
    expect(session2?.counts).toMatchObject({ inserted: 0, failed: 0 });
    expect(clerkRequests(harness.replay.requestedUrls)).toEqual([ROLL_313]);
  });

  it('the next run probes again from the same roll (the failed step left no watermark)', async () => {
    await arrange();
    const broken = createFederalHarness(database.db, {
      faults: new Map([LIST_FAILS]),
      routes: new Map([[ROLL_313, () => new Response('nope', { status: 200 })]]),
    });
    await runHouseVotesStep(broken.deps, federalOptions({ only: 'votes' }));
    const retry = createFederalHarness(database.db, { faults: new Map([LIST_FAILS]) });
    const reports = await runHouseVotesStep(retry.deps, federalOptions({ only: 'votes' }));
    const session2 = reports.find((report) => report.scope === 'federal:votes:119-2');
    expect(session2?.counts).toMatchObject({ inserted: 2, fallback: 2, failed: 0 });
    expect(clerkRequests(retry.replay.requestedUrls)[0]).toBe(ROLL_313);
  });
});
