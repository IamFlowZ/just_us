import { bills, ingestRuns, votePositions, votes } from '@just-us/db';
import type { HttpSuccess } from '@just-us/shared';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import type { CongressSession } from '../calendar.js';
import { houseVoteMembersUrl, houseVotesUrl } from '../congress-gov/congress-gov-urls.js';
import {
  type HouseVoteListPage,
  houseVoteListPageSchema,
} from '../congress-gov/schemas/house-votes.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from '../testing/federal-database.js';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { runHouseVotesStep } from './house-votes-step.js';

const database = useIsolatedTestDatabase();
const PAGE = { offset: 0, limit: 250 };

async function trackDelegation(): Promise<void> {
  await seedReferenceData(database.db);
  await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
}

function membersRequests(requested: readonly string[]): readonly string[] {
  return requested.filter((href) => href.includes('/members?'));
}

function clerkRequests(requested: readonly string[]): readonly string[] {
  return requested.filter((href) => href.startsWith('https://clerk.house.gov/'));
}

/** A stored roll 312 in session 2, so a Clerk probe starts at 313 (recorded: 313, 314, then a 404). */
async function seedStoredRoll312(): Promise<void> {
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

/** pino's numeric levels. */
const LOG_LEVEL = { info: 30, warn: 40 } as const;

describe('runHouseVotesStep (AC4)', () => {
  it('loads both sessions’ roll calls with Indiana positions keyed by bioguideID and partial bills', async () => {
    await trackDelegation();
    const harness = createFederalHarness(database.db);
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
    expect(reports.map((report) => [report.scope, report.status])).toEqual([
      ['federal:votes:119-1', 'succeeded'],
      ['federal:votes:119-2', 'succeeded'],
    ]);
    expect(reports[1]?.counts).toMatchObject({
      fetched: 4,
      inserted: 4,
      failed: 0,
      fallback: 0,
      unresolved: 0,
    });
    expect(reports[1]?.counts.billsCreated).toBe(3);
    const stored = await database.db.select({ sourceId: votes.sourceId }).from(votes);
    expect(stored.map((vote) => vote.sourceId).toSorted()).toEqual([
      '119-1-2',
      '119-1-240',
      '119-1-241',
      '119-1-306',
      '119-2-1',
      '119-2-100',
      '119-2-123',
      '119-2-306',
    ]);
    const [roll100] = await database.db.select().from(votes).where(eq(votes.sourceId, '119-2-100'));
    const positions = await database.db
      .select()
      .from(votePositions)
      .where(eq(votePositions.voteId, roll100?.id ?? ''));
    expect(positions).toHaveLength(9);
    expect(
      positions.every(
        (position) => /^[A-Z]\d{6}$/.test(position.voterKey) && position.legislatorId !== null,
      ),
    ).toBe(true);
    const [hr5103] = await database.db
      .select()
      .from(bills)
      .where(eq(bills.id, roll100?.billId ?? ''));
    expect(hr5103).toMatchObject({
      sourceId: '119-hr-5103',
      title: 'H.R. 5103',
      detailFetchedAt: null,
    });
    expect(reports[1]?.watermark).toEqual(new Date('2026-09-15T22:21:00-04:00'));
  });

  it('makes no /members request on a re-run and reports every vote unchanged', async () => {
    await trackDelegation();
    await runHouseVotesStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'votes' }),
    );
    const harness = createFederalHarness(database.db);
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
    expect(membersRequests(harness.replay.requestedUrls)).toEqual([]);
    expect(reports.map((report) => report.counts.inserted + report.counts.updated)).toEqual([0, 0]);
    expect(reports.every((report) => report.status === 'succeeded')).toBe(true);
  });

  it('falls back to the Clerk XML when /members fails, then upgrades the row in place', async () => {
    await trackDelegation();
    const faults = new Map([[houseVoteMembersUrl(119, 2, 306).href, 500]]);
    const reports = await runHouseVotesStep(
      createFederalHarness(database.db, { faults }).deps,
      federalOptions({ only: 'votes' }),
    );
    expect(reports[1]?.counts).toMatchObject({ fallback: 1, failed: 0, inserted: 4 });
    const [fromClerk] = await database.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-306'));
    expect(fromClerk).toMatchObject({
      source: 'congress_gov',
      sourceUpdatedAt: null,
      sourceUrl: 'https://clerk.house.gov/evs/2026/roll306.xml',
    });
    const healthy = createFederalHarness(database.db);
    const upgraded = await runHouseVotesStep(
      healthy.deps,
      federalOptions({ only: 'votes', explicitSince: new Date('2026-09-20T00:00:00Z') }),
    );
    expect(membersRequests(healthy.replay.requestedUrls)).toEqual([
      houseVoteMembersUrl(119, 2, 306).href,
    ]);
    expect(upgraded[1]?.counts).toMatchObject({ updated: 1 });
    const [fromHouse] = await database.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-2-306'));
    expect(fromHouse).toMatchObject({ id: fromClerk?.id, sourceUpdatedAt: expect.any(Date) });
  });

  it('walks an unordered list to its end: a corrected old vote and a Clerk-sourced row below the old stop point are re-read', async () => {
    await trackDelegation();
    await runHouseVotesStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'votes' }),
    );
    const [roll2Before] = await database.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-1-2'));
    const [roll240Before] = await database.db
      .select()
      .from(votes)
      .where(eq(votes.sourceId, '119-1-240'));
    // Roll 2 (voted 2025-01-03) as loaded before its correction: the list's updateDate is 2025-06-24.
    await database.db
      .update(votes)
      .set({ sourceUpdatedAt: new Date('2025-01-04T18:00:00-05:00') })
      .where(eq(votes.sourceId, '119-1-2'));
    // Roll 240 as a Clerk fallback left it: no house-vote update recorded yet.
    await database.db
      .update(votes)
      .set({ sourceUpdatedAt: null })
      .where(eq(votes.sourceId, '119-1-240'));
    const harness = createFederalHarness(database.db);
    // A recent window: roll 306 (known, unchanged, voted 2025-12-01) is where a stop rule would end
    // this walk, above rolls 241, 240 and 2.
    const reports = await runHouseVotesStep(
      harness.deps,
      federalOptions({ only: 'votes', explicitSince: new Date('2026-09-24T00:00:00Z') }),
    );
    expect(membersRequests(harness.replay.requestedUrls)).toEqual([
      houseVoteMembersUrl(119, 1, 240).href,
      houseVoteMembersUrl(119, 1, 2).href,
    ]);
    expect(reports[0]?.counts).toMatchObject({ fetched: 4, updated: 2, unchanged: 2, failed: 0 });
    const [roll2] = await database.db.select().from(votes).where(eq(votes.sourceId, '119-1-2'));
    expect(roll2).toMatchObject({
      id: roll2Before?.id,
      sourceUpdatedAt: new Date('2025-06-24T08:44:27-04:00'),
    });
    const [roll240] = await database.db.select().from(votes).where(eq(votes.sourceId, '119-1-240'));
    expect(roll240).toMatchObject({
      id: roll240Before?.id,
      sourceUpdatedAt: new Date('2025-09-09T18:53:19-04:00'),
    });
  });

  it('probes the Clerk after a list failure, loads what it finds, and records the step failed', async () => {
    await trackDelegation();
    await seedStoredRoll312();
    const faults = new Map([[houseVotesUrl(119, 2, PAGE).href, 500]]);
    const harness = createFederalHarness(database.db, { faults });
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
    expect(reports[0]?.status).toBe('succeeded');
    expect(reports[1]).toMatchObject({
      status: 'failed',
      watermark: null,
      error: { code: 'HTTP_RETRY_EXHAUSTED' },
    });
    expect(reports[1]?.counts).toMatchObject({ inserted: 2, fallback: 2, failed: 0 });
    expect(clerkRequests(harness.replay.requestedUrls)).toEqual([
      'https://clerk.house.gov/evs/2026/roll313.xml',
      'https://clerk.house.gov/evs/2026/roll314.xml',
      'https://clerk.house.gov/evs/2026/roll315.xml',
    ]);
    expect(harness.logs()).toContainEqual(
      expect.objectContaining({
        level: LOG_LEVEL.info,
        msg: 'Clerk probe reached the newest roll call',
        sourceId: '119-2-315',
      }),
    );
    const [run] = await database.db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, 'federal:votes:119-2'));
    expect(run).toMatchObject({ status: 'failed', watermark: null });
  });

  it.each([
    // A 302 without a Location header: a `not-found` miss with reason 'redirect'.
    ['a redirect', 302, 'not-found'],
    // An empty 200 is not XML: an `unexpected-content` miss.
    ['a body that is not roll-call XML', 200, 'unexpected-content'],
  ] as const)(
    'stops the Clerk probe at %s: that roll counts as failed, with a warning, and nothing past it is requested',
    async (_answer, status, missKind) => {
      await trackDelegation();
      await seedStoredRoll312();
      const faults = new Map([
        [houseVotesUrl(119, 2, PAGE).href, 500],
        [clerkRollCallUrl(2026, 313).href, status],
      ]);
      const harness = createFederalHarness(database.db, { faults });
      const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
      expect(reports[1]).toMatchObject({
        status: 'failed',
        watermark: null,
        error: { code: 'HTTP_RETRY_EXHAUSTED' },
      });
      expect(reports[1]?.counts).toMatchObject({ failed: 1, inserted: 0, fallback: 0 });
      expect(clerkRequests(harness.replay.requestedUrls)).toEqual([
        clerkRollCallUrl(2026, 313).href,
      ]);
      const logs = harness.logs();
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: LOG_LEVEL.warn,
          msg: expect.stringMatching(/^Clerk probe stopped: /),
          sourceId: '119-2-313',
          miss: missKind,
          status,
        }),
      );
      expect(logs).not.toContainEqual(
        expect.objectContaining({ msg: 'Clerk probe reached the newest roll call' }),
      );
    },
  );
});

describe('runHouseVotesStep: a rejected key', () => {
  it('fails the session at once on a 403 list response and never probes the Clerk', async () => {
    await trackDelegation();
    const faults = new Map([[houseVotesUrl(119, 2, PAGE).href, 403]]);
    const harness = createFederalHarness(database.db, { faults });
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
    expect(reports[1]).toMatchObject({ status: 'failed', error: { code: 'HTTP_STATUS' } });
    expect(
      harness.replay.requestedUrls.some((href) => href.startsWith('https://clerk.house.gov/')),
    ).toBe(false);
  });
});

describe('runHouseVotesStep over ordered lists (test double over recorded items)', () => {
  async function recordedItems(session: CongressSession) {
    return (await readJsonFixture(houseVotesUrl(119, session, PAGE), houseVoteListPageSchema)).value
      .houseRollCallVotes;
  }

  function pageOf(
    items: HouseVoteListPage['houseRollCallVotes'],
    totalCount: number,
  ): HttpSuccess<HouseVoteListPage> {
    return {
      value: { houseRollCallVotes: items, pagination: { count: totalCount } },
      meta: {
        endpoint: 'GET https://api.congress.gov/v3/house-vote',
        status: 200,
        headers: {},
        fetchedAt: '2026-09-26T12:00:00.000Z',
        bodySha256: null,
        bodyBytes: 0,
        attempts: 1,
        totalDurationMs: 0,
      },
    };
  }

  it.each([
    ['descending', [306, 123, 100, 1], [0]],
    ['ascending', [1, 100, 123, 306], [0, 2]],
  ] as const)(
    '%s pages stop at a known, unchanged old vote without requesting later pages',
    async (_order, rolls, expectedOffsets) => {
      await trackDelegation();
      await runHouseVotesStep(
        createFederalHarness(database.db).deps,
        federalOptions({ only: 'votes' }),
      );
      const items = await recordedItems(2);
      const ordered = rolls
        .map((roll) => items.find((item) => item.rollCallNumber === roll))
        .filter((item) => item !== undefined);
      const harness = createFederalHarness(database.db);
      const requestedOffsets: number[] = [];
      const congressGov = {
        ...harness.deps.congressGov,
        pageSize: 2,
        getHouseVotePage: (_congress: number, session: CongressSession, offset: number) => {
          if (session === 1) {
            return harness.deps.congressGov.getHouseVotePage(119, 1, 0);
          }
          requestedOffsets.push(offset);
          return Promise.resolve(pageOf(ordered.slice(offset, offset + 2), ordered.length));
        },
      };
      const reports = await runHouseVotesStep(
        { ...harness.deps, congressGov },
        federalOptions({ only: 'votes', explicitSince: new Date('2026-09-10T00:00:00Z') }),
      );
      expect(requestedOffsets).toEqual(expectedOffsets);
      expect(reports[1]?.status).toBe('succeeded');
      expect(membersRequests(harness.replay.requestedUrls)).toEqual([]);
    },
  );
});
