/**
 * M1-08 P3: after a house-vote list failure, the Clerk probe stops at the first roll it cannot load,
 * whatever the failure (a miss, a thrown schema mismatch, a transport failure). Only a 404 means
 * "past the newest roll call".
 */
import { votes } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import { houseVotesUrl } from '../congress-gov/congress-gov-urls.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';
import { rollCallVoteUrl } from '../senate/senate-gov-urls.js';
import { readFixtureBody } from '../senate/testing/fixture-documents.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from '../testing/federal-database.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { CLERK_PROBE_STOPPED_LOG_MESSAGE, runHouseVotesStep } from './house-votes-step.js';

const database = useIsolatedTestDatabase();
const PAGE = { offset: 0, limit: 250 };
/** pino's warn level. */
const WARN = 40;
const LIST_FAILS = [houseVotesUrl(119, 2, PAGE).href, 500] as const;

/** The delegation, and a stored roll 312 in session 2 so the probe starts at 313. */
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
  return requested.filter((href) => href.startsWith('https://clerk.house.gov/'));
}

describe('the Clerk probe stops at the first roll it cannot load (P3)', () => {
  it('a thrown schema mismatch (a senate.gov roll call served at a Clerk URL) fails that roll and stops', async () => {
    await arrange();
    // A real recorded document of the wrong shape: valid XML, not a Clerk roll call.
    const senateXml = readFixtureBody(rollCallVoteUrl(119, 2, 244));
    const harness = createFederalHarness(database.db, {
      faults: new Map([LIST_FAILS]),
      routes: new Map([
        [
          clerkRollCallUrl(2026, 313).href,
          () => new Response(senateXml, { status: 200, headers: { 'content-type': 'text/xml' } }),
        ],
      ]),
    });
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));

    expect(reports[1]).toMatchObject({ status: 'failed', watermark: null });
    expect(reports[1]?.counts).toMatchObject({
      failed: 1,
      inserted: 0,
      failedByKind: { HTTP_SCHEMA_MISMATCH: 1 },
    });
    expect(clerkRequests(harness.replay.requestedUrls)).toEqual([clerkRollCallUrl(2026, 313).href]);
    expect(harness.logs()).toContainEqual(
      expect.objectContaining({
        level: WARN,
        msg: CLERK_PROBE_STOPPED_LOG_MESSAGE,
        sourceId: '119-2-313',
        probed: 0,
        kind: 'HTTP_SCHEMA_MISMATCH',
      }),
    );
  });

  it('a transport failure after retries also stops at the first roll', async () => {
    await arrange();
    const harness = createFederalHarness(database.db, {
      faults: new Map([LIST_FAILS, [clerkRollCallUrl(2026, 313).href, 503]]),
    });
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));

    expect(reports[1]?.counts).toMatchObject({
      failed: 1,
      failedByKind: { HTTP_RETRY_EXHAUSTED: 1 },
    });
    // Every retry of 313, and nothing past it.
    expect(new Set(clerkRequests(harness.replay.requestedUrls))).toEqual(
      new Set([clerkRollCallUrl(2026, 313).href]),
    );
    expect(harness.logs()).toContainEqual(
      expect.objectContaining({
        msg: CLERK_PROBE_STOPPED_LOG_MESSAGE,
        sourceId: '119-2-313',
        kind: 'HTTP_RETRY_EXHAUSTED',
      }),
    );
  });

  it('a 404 still ends the probe normally: what it found loads, nothing failed', async () => {
    await arrange();
    const harness = createFederalHarness(database.db, { faults: new Map([LIST_FAILS]) });
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));

    expect(reports[1]?.counts).toMatchObject({ inserted: 2, fallback: 2, failed: 0 });
    expect(reports[1]?.counts).not.toHaveProperty('failedByKind');
    expect(clerkRequests(harness.replay.requestedUrls)).toEqual([
      clerkRollCallUrl(2026, 313).href,
      clerkRollCallUrl(2026, 314).href,
      clerkRollCallUrl(2026, 315).href,
    ]);
    expect(harness.logs()).not.toContainEqual(
      expect.objectContaining({ msg: CLERK_PROBE_STOPPED_LOG_MESSAGE }),
    );
  });
});
