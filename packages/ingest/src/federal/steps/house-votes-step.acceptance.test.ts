/**
 * Acceptance tests for `runHouseVotesStep`'s newest-first walk over an **unordered** list (AC4, and
 * the implementation log's deviation from the design: the real, recorded house-vote list is
 * unordered, not descending). Every dependency is a hand-built double so the exact scenarios the
 * implementer's attack list calls out can be engineered precisely, without a database:
 *   - a new vote appearing in a later page than an older, already-known one;
 *   - a known vote whose `updateDate` has changed (must never be treated as "known unchanged");
 *   - a list with fewer votes than are already stored (must not crash or hang).
 */
import type { HttpResult, HttpSuccess } from '@just-us/shared';
import { ok } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import type { IngestRunStore } from '../../common/ingest-run-store.js';
import type { CongressGovClient } from '../congress-gov/congress-gov-client.js';
import type {
  HouseVoteListItem,
  HouseVoteListPage,
  HouseVoteMemberVotes,
} from '../congress-gov/schemas/house-votes.js';
import type { HouseClerkClient } from '../house-clerk/house-clerk-client.js';
import type { FederalReader, StoredVote } from '../store/federal-reader.js';
import type { FederalWriter } from '../store/federal-writer.js';
import { captureLogger, federalOptions } from '../testing/federal-harness.js';
import { runHouseVotesStep } from './house-votes-step.js';
import type { FederalDependencies } from './step-runner.js';

function track<F extends (...args: never[]) => Promise<unknown>>(
  implementation: F,
): { readonly fn: F; readonly calls: () => readonly Parameters<F>[] } {
  const calls: Parameters<F>[] = [];
  const fn = ((...args: Parameters<F>) => {
    calls.push(args);
    return implementation(...args);
  }) as F;
  return { fn, calls: () => calls };
}

function notImplemented<F extends (...args: never[]) => Promise<unknown>>(name: string): F {
  return ((): Promise<never> =>
    Promise.reject(new Error(`${name} must not be called in this test`))) as unknown as F;
}

const CLOCK = { now: () => Date.parse('2026-09-26T12:00:00Z'), sleep: () => Promise.resolve() };

function listItem(overrides: Partial<HouseVoteListItem> = {}): HouseVoteListItem {
  return {
    congress: 119,
    sessionNumber: 2,
    rollCallNumber: 1,
    startDate: '2026-09-01T12:00:00-04:00',
    updateDate: '2026-09-01T18:00:00-04:00',
    result: 'Passed',
    voteType: '1/2',
    legislationType: null,
    legislationNumber: null,
    legislationUrl: null,
    amendmentType: null,
    amendmentNumber: null,
    sourceDataURL: null,
    ...overrides,
  };
}

function memberVotes(overrides: Partial<HouseVoteMemberVotes> = {}): HouseVoteMemberVotes {
  return {
    congress: 119,
    sessionNumber: 2,
    rollCallNumber: 1,
    startDate: '2026-09-01T12:00:00-04:00',
    updateDate: '2026-09-01T18:00:00-04:00',
    result: 'Passed',
    voteType: '1/2',
    legislationType: null,
    legislationNumber: null,
    legislationUrl: null,
    amendmentType: null,
    amendmentNumber: null,
    sourceDataURL: null,
    voteQuestion: 'On Passage',
    results: [{ bioguideID: 'B001307', lastName: 'Baird', voteCast: 'Yea', voteState: 'IN' }],
    ...overrides,
  };
}

function page(items: readonly HouseVoteListItem[], count: number): HttpSuccess<HouseVoteListPage> {
  return {
    value: { houseRollCallVotes: [...items], pagination: { count } },
    meta: {
      endpoint: 'GET https://api.congress.gov/v3/house-vote/119/2',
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

interface SessionTwoScript {
  /** Session-2 pages, keyed by offset. */
  readonly pages: ReadonlyMap<number, HttpSuccess<HouseVoteListPage>>;
  readonly pageSize: number;
  /** Roll number -> the /members response for it (only fetched rolls need an entry). */
  readonly membersByRoll: ReadonlyMap<number, HouseVoteMemberVotes>;
  readonly stored: ReadonlyMap<string, StoredVote>;
}

function harness(script: SessionTwoScript) {
  const emptyFirstSessionPage = page([], 0);
  const getHouseVotePage = track<CongressGovClient['getHouseVotePage']>(
    async (_congress, session, offset) => {
      if (session === 1) {
        return emptyFirstSessionPage;
      }
      const found = script.pages.get(offset);
      if (found === undefined) {
        throw new Error(`no scripted page for session ${session} offset ${offset}`);
      }
      return found;
    },
  );
  const getHouseVoteMembers = track<CongressGovClient['getHouseVoteMembers']>(
    async (_congress, _session, rollCallNumber): Promise<HttpResult<HouseVoteMemberVotes>> => {
      const found = script.membersByRoll.get(rollCallNumber);
      if (found === undefined) {
        throw new Error(`no scripted /members response for roll ${rollCallNumber}`);
      }
      return ok({
        value: found,
        meta: {
          endpoint: `GET https://api.congress.gov/v3/house-vote/119/2/${rollCallNumber}/members`,
          status: 200,
          headers: {},
          fetchedAt: '2026-09-26T12:00:00.000Z',
          bodySha256: null,
          bodyBytes: 0,
          attempts: 1,
          totalDurationMs: 0,
        },
      });
    },
  );
  const loadVote = track<FederalWriter['loadVote']>(async (_vote, stored) => ({
    outcome: stored === undefined ? 'inserted' : 'updated',
    createdBill: false,
    removed: 0,
    restored: 0,
  }));

  const congressGov: CongressGovClient = {
    listStateMembers: notImplemented('listStateMembers'),
    listMemberLegislation: notImplemented('listMemberLegislation'),
    listUpdatedBills: notImplemented('listUpdatedBills'),
    listBillCosponsors: notImplemented('listBillCosponsors'),
    listBillActions: notImplemented('listBillActions'),
    listBillTextVersions: notImplemented('listBillTextVersions'),
    listBillSummaries: notImplemented('listBillSummaries'),
    getMember: notImplemented('getMember'),
    getBill: notImplemented('getBill'),
    getHouseVotePage: getHouseVotePage.fn,
    getHouseVoteMembers: getHouseVoteMembers.fn,
    pageSize: script.pageSize,
    rateLimitStatus: () => null,
  };
  const houseClerk: HouseClerkClient = { getRollCall: notImplemented('getRollCall') };
  const reader: FederalReader = {
    findCongressSessionId: notImplemented('findCongressSessionId'),
    trackedMembers: notImplemented('trackedMembers'),
    legislatorIdsByBioguide: async () => new Map([['B001307', 'legislator-baird']]),
    storedBills: notImplemented('storedBills'),
    hydratedIndianaPairs: notImplemented('hydratedIndianaPairs'),
    hydrationCandidates: notImplemented('hydrationCandidates'),
    storedHouseVotes: async () => script.stored,
    maxStoredRollCall: notImplemented('maxStoredRollCall'),
  };
  const writer: FederalWriter = {
    ensureCongressSession: async () => 'session-119',
    loadMember: notImplemented('loadMember'),
    deactivateMissingMembers: notImplemented('deactivateMissingMembers'),
    loadPartialBill: notImplemented('loadPartialBill'),
    loadHydratedBill: notImplemented('loadHydratedBill'),
    touchBillDetailFetchedAt: notImplemented('touchBillDetailFetchedAt'),
    loadVote: loadVote.fn,
  };
  const runs: IngestRunStore = {
    lastSuccessfulWatermark: async () => new Date('2026-09-10T00:00:00Z'),
    lastSuccessfulFullPass: notImplemented('lastSuccessfulFullPass'),
    lastSuccessfulRunStart: notImplemented('lastSuccessfulRunStart'),
    lastSuccessfulSourceModifiedAt: notImplemented('lastSuccessfulSourceModifiedAt'),
    recordProgress: notImplemented('recordProgress'),
    start: async () => 'run-1',
    finish: async () => undefined,
    abandonStaleRuns: notImplemented('abandonStaleRuns'),
  };
  const deps: FederalDependencies = {
    congressGov,
    houseClerk,
    reader,
    writer,
    runs,
    clock: CLOCK,
    logger: captureLogger().logger,
  };
  return { deps, getHouseVoteMembers, loadVote };
}

describe('runHouseVotesStep over an unordered list: the attack list', () => {
  it('discovers new votes wherever they land in the fetch order, refetches a changed old vote, and walks past known, unchanged old ones without a request', async () => {
    // Page 0's own roll numbers are non-monotonic (10, 50, 5): detectRollCallOrder must classify
    // this as 'unordered', so the whole list is read before anything is walked.
    const pageSize = 3;
    const stored: ReadonlyMap<string, StoredVote> = new Map([
      [
        '119-2-5',
        { id: 'vote-5', sourceId: '119-2-5', sourceUpdatedAt: new Date('2026-09-01T22:00:00Z') },
      ],
      [
        '119-2-10',
        { id: 'vote-10', sourceId: '119-2-10', sourceUpdatedAt: new Date('2026-09-09T22:00:00Z') },
      ],
      [
        '119-2-20',
        { id: 'vote-20', sourceId: '119-2-20', sourceUpdatedAt: new Date('2026-09-05T22:00:00Z') },
      ],
    ]);
    const { deps, getHouseVoteMembers } = harness({
      pageSize,
      stored,
      pages: new Map([
        [
          0,
          page(
            [
              listItem({
                rollCallNumber: 10,
                updateDate: '2026-09-09T18:00:00-04:00',
                startDate: '2026-09-09T12:00:00-04:00',
              }),
              listItem({
                rollCallNumber: 50,
                startDate: '2026-09-20T12:00:00-04:00',
                updateDate: '2026-09-20T18:00:00-04:00',
              }),
              listItem({
                rollCallNumber: 5,
                updateDate: '2026-09-01T18:00:00-04:00',
                startDate: '2026-09-01T12:00:00-04:00',
              }),
            ],
            5,
          ),
        ],
        [
          3,
          page(
            [
              listItem({
                rollCallNumber: 30,
                startDate: '2026-09-15T12:00:00-04:00',
                updateDate: '2026-09-15T18:00:00-04:00',
              }),
              listItem({
                rollCallNumber: 20,
                updateDate: '2026-09-25T18:00:00-04:00',
                startDate: '2026-09-05T12:00:00-04:00',
              }),
            ],
            5,
          ),
        ],
      ]),
      membersByRoll: new Map([
        [50, memberVotes({ rollCallNumber: 50 })],
        [30, memberVotes({ rollCallNumber: 30 })],
        [20, memberVotes({ rollCallNumber: 20 })],
      ]),
    });

    const reports = await runHouseVotesStep(
      deps,
      federalOptions({ only: 'votes', explicitSince: new Date('2026-09-10T00:00:00Z') }),
    );
    const session2 = reports.find((report) => report.scope === 'federal:votes:119-2');

    // Roll 50 and 30 are new (mid-list relative to fetch order, but that never matters once
    // buffered and sorted); roll 20 is old but *changed*, so it is refetched too. Rolls 10 and 5
    // are known-unchanged: an unordered list is walked to its end (review fix: the stop rule
    // applies to ordered lists only), and a known, unchanged vote costs no request.
    expect(
      getHouseVoteMembers
        .calls()
        .map(([, , rollCallNumber]) => rollCallNumber)
        .toSorted(),
    ).toEqual([20, 30, 50]);
    expect(session2?.status).toBe('succeeded');
    expect(session2?.counts).toMatchObject({
      fetched: 5,
      inserted: 2,
      updated: 1,
      unchanged: 2,
      failed: 0,
    });
  });

  it('does not crash or hang when the current list is entirely disjoint from, and smaller than, what is already stored', async () => {
    const manyKnownVotes: ReadonlyMap<string, StoredVote> = new Map(
      [100, 90, 80, 70, 60].map((roll) => [
        `119-2-${roll}`,
        {
          id: `vote-${roll}`,
          sourceId: `119-2-${roll}`,
          sourceUpdatedAt: new Date('2026-08-01T00:00:00Z'),
        },
      ]),
    );
    const { deps } = harness({
      pageSize: 250,
      stored: manyKnownVotes,
      pages: new Map([
        [
          0,
          page(
            [listItem({ rollCallNumber: 16 }), listItem({ rollCallNumber: 15 })],
            2, // far fewer than the 5 already stored
          ),
        ],
      ]),
      membersByRoll: new Map([
        [16, memberVotes({ rollCallNumber: 16 })],
        [15, memberVotes({ rollCallNumber: 15 })],
      ]),
    });

    const reports = await runHouseVotesStep(deps, federalOptions({ only: 'votes' }));
    const session2 = reports.find((report) => report.scope === 'federal:votes:119-2');
    expect(session2?.status).toBe('succeeded');
    expect(session2?.counts).toMatchObject({ inserted: 2, failed: 0 });
  });

  it('walks every item of an unordered list, so "fetched" is exactly the number of items walked (review fix: once the stop rule stopped this walk partway while "fetched" still counted the whole list)', async () => {
    const stored: ReadonlyMap<string, StoredVote> = new Map([
      [
        '119-2-5',
        { id: 'vote-5', sourceId: '119-2-5', sourceUpdatedAt: new Date('2026-09-01T22:00:00Z') },
      ],
      [
        '119-2-10',
        { id: 'vote-10', sourceId: '119-2-10', sourceUpdatedAt: new Date('2026-09-09T22:00:00Z') },
      ],
    ]);
    const { deps, getHouseVoteMembers } = harness({
      pageSize: 3,
      stored,
      pages: new Map([
        [
          0,
          page(
            [
              listItem({
                rollCallNumber: 10,
                updateDate: '2026-09-09T18:00:00-04:00',
                startDate: '2026-09-09T12:00:00-04:00',
              }),
              listItem({ rollCallNumber: 50, startDate: '2026-09-20T12:00:00-04:00' }),
              listItem({
                rollCallNumber: 5,
                updateDate: '2026-09-01T18:00:00-04:00',
                startDate: '2026-09-01T12:00:00-04:00',
              }),
            ],
            3,
          ),
        ],
      ]),
      membersByRoll: new Map([[50, memberVotes({ rollCallNumber: 50 })]]),
    });
    const reports = await runHouseVotesStep(
      deps,
      federalOptions({ only: 'votes', explicitSince: new Date('2026-09-10T00:00:00Z') }),
    );
    const session2 = reports.find((report) => report.scope === 'federal:votes:119-2');
    // The walk visits 50 (loaded), 10 and 5 (known, unchanged: no request): three outcomes.
    expect(getHouseVoteMembers.calls().map(([, , rollCallNumber]) => rollCallNumber)).toEqual([50]);
    expect(session2?.counts).toMatchObject({ inserted: 1, unchanged: 2, failed: 0 });
    // `fetched` counts exactly the items walked.
    expect(session2?.counts.fetched).toBe(
      (session2?.counts.inserted ?? 0) + (session2?.counts.unchanged ?? 0),
    );
    expect(session2?.counts.fetched).toBe(3);
  });
});
