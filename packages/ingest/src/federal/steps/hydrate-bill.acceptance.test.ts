/**
 * Acceptance tests for `hydrateBill` (AC2, §4.4 of the design), independent of the implementer's own
 * tests. Every Congress.gov and writer call is a hand-built double so the exact request shape (which
 * sub-resources get fetched, and when the short-circuit skips all of them) can be asserted precisely,
 * without needing a database.
 */
import type { HttpResponseMeta } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import type { IngestRunStore } from '../../common/ingest-run-store.js';
import type { BillKey } from '../bill-types.js';
import type { CongressGovClient } from '../congress-gov/congress-gov-client.js';
import type { BillDetail } from '../congress-gov/schemas/bills.js';
import type { HouseClerkClient } from '../house-clerk/house-clerk-client.js';
import type { FederalReader, StoredBill } from '../store/federal-reader.js';
import type { FederalWriter } from '../store/federal-writer.js';
import { FROZEN_CLOCK } from '../testing/federal-fixtures.js';
import { captureLogger } from '../testing/federal-harness.js';
import { hydrateBill } from './hydrate-bill.js';
import type { FederalDependencies } from './step-runner.js';

/** Wraps `implementation` so calls can be counted and inspected, without vi.fn's typing friction. */
function track<F extends (...args: never[]) => Promise<unknown>>(
  implementation: F,
): {
  readonly fn: F;
  readonly callCount: () => number;
  readonly calls: () => readonly Parameters<F>[];
} {
  const calls: Parameters<F>[] = [];
  const fn = ((...args: Parameters<F>) => {
    calls.push(args);
    return implementation(...args);
  }) as F;
  return { fn, callCount: () => calls.length, calls: () => calls };
}

function notImplemented<F extends (...args: never[]) => Promise<unknown>>(name: string): F {
  return ((): Promise<never> =>
    Promise.reject(new Error(`${name} must not be called in this test`))) as unknown as F;
}

function detail(overrides: Partial<BillDetail> = {}): BillDetail {
  return {
    congress: 119,
    type: 'HR',
    number: '1',
    title: 'A bill to do a thing',
    introducedDate: '2025-01-15',
    policyArea: { name: 'Health' },
    latestAction: { actionDate: '2026-01-01', text: 'Referred to committee' },
    legislationUrl: null,
    sponsors: [],
    cosponsors: null,
    actions: null,
    textVersions: null,
    summaries: null,
    updateDate: '2026-01-01T00:00:00Z',
    updateDateIncludingText: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function meta(overrides: Partial<HttpResponseMeta> = {}): HttpResponseMeta {
  return {
    endpoint: 'GET https://api.congress.gov/v3/bill/119/hr/1',
    status: 200,
    headers: {},
    fetchedAt: '2026-09-26T12:00:00.000Z',
    bodySha256: null,
    bodyBytes: 0,
    attempts: 1,
    totalDurationMs: 0,
    ...overrides,
  };
}

const KEY: BillKey = { congress: 119, type: 'hr', number: 1 };
const EMPTY_PAGE = { items: [], pages: 1, lastMeta: meta() };

/** A hydrated `StoredBill`: `partial` is null once `detail_fetched_at` is set. */
function hydratedStoredBill(overrides: Partial<Omit<StoredBill, 'partial'>> = {}): StoredBill {
  return {
    id: 'bill-1',
    sourceId: '119-hr-1',
    detailFetchedAt: new Date('2026-05-02T00:00:00Z'),
    sourceUpdatedAt: new Date('2026-05-01T00:00:00Z'),
    partial: null,
    ...overrides,
  };
}

function harness(billDetail: BillDetail) {
  const getBill = track<CongressGovClient['getBill']>(async () => ({
    value: billDetail,
    meta: meta(),
  }));
  const listBillCosponsors = track<CongressGovClient['listBillCosponsors']>(async () => EMPTY_PAGE);
  const listBillActions = track<CongressGovClient['listBillActions']>(async () => EMPTY_PAGE);
  const listBillTextVersions = track<CongressGovClient['listBillTextVersions']>(
    async () => EMPTY_PAGE,
  );
  const listBillSummaries = track<CongressGovClient['listBillSummaries']>(async () => EMPTY_PAGE);
  const loadHydratedBill = track<FederalWriter['loadHydratedBill']>(async () => ({
    outcome: 'updated',
    removed: 0,
    restored: 0,
  }));
  const touchBillDetailFetchedAt = track<FederalWriter['touchBillDetailFetchedAt']>(
    async () => undefined,
  );

  const congressGov: CongressGovClient = {
    listStateMembers: notImplemented('listStateMembers'),
    listMemberLegislation: notImplemented('listMemberLegislation'),
    listUpdatedBills: notImplemented('listUpdatedBills'),
    listBillCosponsors: listBillCosponsors.fn,
    listBillActions: listBillActions.fn,
    listBillTextVersions: listBillTextVersions.fn,
    listBillSummaries: listBillSummaries.fn,
    getMember: notImplemented('getMember'),
    getBill: getBill.fn,
    getHouseVotePage: notImplemented('getHouseVotePage'),
    getHouseVoteMembers: notImplemented('getHouseVoteMembers'),
    pageSize: 250,
    rateLimitStatus: () => null,
  };
  const houseClerk: HouseClerkClient = { getRollCall: notImplemented('getRollCall') };
  const reader: FederalReader = {
    findCongressSessionId: notImplemented('findCongressSessionId'),
    trackedMembers: notImplemented('trackedMembers'),
    legislatorIdsByBioguide: notImplemented('legislatorIdsByBioguide'),
    storedBills: notImplemented('storedBills'),
    hydratedIndianaPairs: notImplemented('hydratedIndianaPairs'),
    hydrationCandidates: notImplemented('hydrationCandidates'),
    storedHouseVotes: notImplemented('storedHouseVotes'),
    maxStoredRollCall: notImplemented('maxStoredRollCall'),
  };
  const writer: FederalWriter = {
    ensureCongressSession: notImplemented('ensureCongressSession'),
    loadMember: notImplemented('loadMember'),
    deactivateMissingMembers: notImplemented('deactivateMissingMembers'),
    loadPartialBill: notImplemented('loadPartialBill'),
    loadHydratedBill: loadHydratedBill.fn,
    touchBillDetailFetchedAt: touchBillDetailFetchedAt.fn,
    loadVote: notImplemented('loadVote'),
  };
  const runs: IngestRunStore = {
    lastSuccessfulWatermark: notImplemented('lastSuccessfulWatermark'),
    lastSuccessfulFullPass: notImplemented('lastSuccessfulFullPass'),
    lastSuccessfulRunStart: notImplemented('lastSuccessfulRunStart'),
    lastSuccessfulSourceModifiedAt: notImplemented('lastSuccessfulSourceModifiedAt'),
    recordProgress: notImplemented('recordProgress'),
    start: notImplemented('start'),
    finish: notImplemented('finish'),
    abandonStaleRuns: notImplemented('abandonStaleRuns'),
  };
  const deps: FederalDependencies = {
    congressGov,
    houseClerk,
    reader,
    writer,
    runs,
    clock: FROZEN_CLOCK,
    logger: captureLogger().logger,
  };
  return {
    deps,
    spies: {
      getBill,
      listBillCosponsors,
      listBillActions,
      listBillTextVersions,
      listBillSummaries,
      loadHydratedBill,
      touchBillDetailFetchedAt,
    },
  };
}

const BASE_INPUT = {
  key: KEY,
  force: false,
  tag: 'hydrated' as const,
  sessionId: 'session-119',
  legislatorIds: new Map<string, string>(),
};

describe('hydrateBill: sub-resources are fetched only when their container announces items', () => {
  it('never fetches cosponsors, actions, versions or summaries when every container is absent', async () => {
    const { deps, spies } = harness(detail());
    await hydrateBill(deps, { ...BASE_INPUT, stored: undefined });
    expect(spies.listBillCosponsors.callCount()).toBe(0);
    expect(spies.listBillActions.callCount()).toBe(0);
    expect(spies.listBillTextVersions.callCount()).toBe(0);
    expect(spies.listBillSummaries.callCount()).toBe(0);
    expect(spies.loadHydratedBill.callCount()).toBe(1);
  });

  it('fetches only the sub-resources whose container reports a positive count', async () => {
    const { deps, spies } = harness(
      detail({
        cosponsors: { count: 2 },
        actions: null,
        textVersions: { count: 0 },
        summaries: { count: 1 },
      }),
    );
    await hydrateBill(deps, { ...BASE_INPUT, stored: undefined });
    expect(spies.listBillCosponsors.callCount()).toBe(1);
    expect(spies.listBillActions.callCount()).toBe(0); // container absent
    expect(spies.listBillTextVersions.callCount()).toBe(0); // count is 0
    expect(spies.listBillSummaries.callCount()).toBe(1);
  });
});

describe('hydrateBill: the §4.4 short-circuit', () => {
  it('does one request and touches detail_fetched_at when the source has not changed since the last hydration', async () => {
    const unchanged = detail({ updateDateIncludingText: '2026-05-01T00:00:00Z' });
    const { deps, spies } = harness(unchanged);
    const outcome = await hydrateBill(deps, { ...BASE_INPUT, stored: hydratedStoredBill() });
    expect(spies.listBillCosponsors.callCount()).toBe(0);
    expect(spies.loadHydratedBill.callCount()).toBe(0);
    expect(spies.touchBillDetailFetchedAt.calls()).toEqual([
      ['bill-1', new Date(FROZEN_CLOCK.now())],
    ]);
    expect(outcome).toMatchObject({ kind: 'loaded', outcome: 'unchanged', tags: ['hydrated'] });
  });

  it('a forced refresh bypasses the short-circuit even when the timestamps still agree', async () => {
    const unchanged = detail({
      updateDateIncludingText: '2026-05-01T00:00:00Z',
      cosponsors: { count: 1 },
    });
    const { deps, spies } = harness(unchanged);
    await hydrateBill(deps, { ...BASE_INPUT, force: true, stored: hydratedStoredBill() });
    expect(spies.listBillCosponsors.callCount()).toBe(1);
    expect(spies.loadHydratedBill.callCount()).toBe(1);
    expect(spies.touchBillDetailFetchedAt.callCount()).toBe(0);
  });

  it('a changed updateDateIncludingText also bypasses the short-circuit', async () => {
    const { deps, spies } = harness(detail({ updateDateIncludingText: '2026-05-03T00:00:00Z' }));
    await hydrateBill(deps, { ...BASE_INPUT, stored: hydratedStoredBill() });
    expect(spies.loadHydratedBill.callCount()).toBe(1);
  });
});

describe('hydrateBill: identity guard', () => {
  it('throws SourceDataError without writing anything when the detail names a different bill', async () => {
    const { deps, spies } = harness(detail({ number: '2' }));
    await expect(hydrateBill(deps, { ...BASE_INPUT, stored: undefined })).rejects.toBeInstanceOf(
      SourceDataError,
    );
    expect(spies.listBillCosponsors.callCount()).toBe(0);
    expect(spies.loadHydratedBill.callCount()).toBe(0);
  });
});

describe('hydrateBill: unresolved counts pass through to the item outcome', () => {
  it('carries unresolvedCount from the mapping into the outcome (a tracked-state sponsor not yet a legislator)', async () => {
    const { deps } = harness(
      detail({
        sponsors: [{ bioguideId: 'Y000064', fullName: 'Todd Young', state: 'IN' }],
        summaries: { count: 1 },
      }),
    );
    const outcome = await hydrateBill(deps, {
      ...BASE_INPUT,
      stored: undefined,
      legislatorIds: new Map(),
    });
    expect(outcome).toMatchObject({ kind: 'loaded', unresolved: 1 });
  });
});
