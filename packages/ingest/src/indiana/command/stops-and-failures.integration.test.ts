import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestRuns, legislators, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { HttpDailyBudgetExhaustedError, HttpRetryExhaustedError } from '@just-us/shared';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import type { OpenStatesBillsQuery, OpenStatesPeopleQuery } from '../client/urls.js';
import { OpenStatesRateLimitPersistedError } from '../errors.js';
import {
  createFakeOpenStates,
  type FakeOpenStatesOptions,
} from '../test-support/fake-open-states.js';
import { type HarnessRunOptions, runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  BULK_TRIMMED_ARCHIVE_PATH,
  recordedBills,
  recordedRosterSlice,
} from '../test-support/recorded-fixtures.js';

const NOW = '2026-09-27T22:00:00.000Z';
const BILLS_SCOPE = 'indiana:bills:2026';
const SMALL_ROSTER = recordedRosterSlice(20);
const SMALL_ROSTER_MINIMUM = 10;

function sessionPages(query: OpenStatesBillsQuery): readonly (readonly OpenStatesBillDto[])[] {
  return query.kind === 'session' || query.kind === 'updated-since'
    ? [recordedBills('session-1'), recordedBills('session-2')]
    : [[]];
}

describe('ingest indiana stops and failures', () => {
  const database = useTestDatabase();
  let runNumber = 0;

  beforeEach(async () => {
    await seedAll(database.db);
  });

  function run(
    flags: HarnessRunOptions['flags'],
    fake: FakeOpenStatesOptions = {},
    extra: Partial<HarnessRunOptions> = {},
  ) {
    runNumber += 1;
    let requests = (): number => 0;
    let peopleQueries = (): readonly OpenStatesPeopleQuery[] => [];
    // A 20-member roster slice with no one to hydrate: none of these outcomes depends on the roster.
    return runHarnessedIngest(database.db, {
      now: new Date(Date.parse(NOW) + runNumber * 60_000).toISOString(),
      flags,
      minimumRosterSize: SMALL_ROSTER_MINIMUM,
      openStates: (meter) => {
        const created = createFakeOpenStates(meter, {
          bills: sessionPages,
          currentPeople: SMALL_ROSTER,
          knownPeople: [],
          ...fake,
        });
        requests = created.requests;
        peopleQueries = created.peopleQueries;
        return created.client;
      },
      ...extra,
    }).then((result) => ({
      ...result,
      requests: () => requests(),
      peopleQueries: () => peopleQueries(),
    }));
  }

  async function billRuns() {
    return database.db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, BILLS_SCOPE))
      .orderBy(asc(ingestRuns.startedAt));
  }

  it('the daily budget running out mid-scan: run failed with OPENSTATES_QUOTA_STOP, progress kept, no watermark, exit 75; the next run re-covers the window', async () => {
    const first = await run({ full: true });
    expect(first.report.bills.status).toBe('succeeded');
    const watermark = first.report.bills.watermark;

    // Request 1 jurisdiction, 2 people, 3 the first updated_since page, 4 the second: refused.
    const stopped = await run(
      {},
      {
        failAtRequest: {
          number: 4,
          error: new HttpDailyBudgetExhaustedError({
            host: 'v3.openstates.org',
            limit: 250,
            used: 250,
            resetsAt: '2026-09-28T00:00:00.000Z',
          }),
        },
      },
    );
    expect(stopped.report.exitCode).toBe(75);
    expect(stopped.report.stop).toEqual({
      kind: 'client-daily-budget',
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(stopped.report.bills.status).toBe('stopped');
    const [, stoppedRun] = await billRuns();
    expect(stoppedRun).toMatchObject({
      status: 'failed',
      watermark: null,
      error: 'OPENSTATES_QUOTA_STOP: client-daily-budget; resets at 2026-09-28T00:00:00.000Z',
    });
    expect(stoppedRun?.counts).toMatchObject({ fetched: 3, unchanged: 3, apiRequests: 1 });
    // Re-resolution still ran (DB only), so the session-wide unresolved count is reported.
    expect(stoppedRun?.counts).toHaveProperty('positionsUnresolved');

    // The next run's default since still comes from the last successful watermark.
    const resumed = await run({});
    const expectedSince = new Date(Date.parse(watermark ?? '') - 86_400_000);
    expect(resumed.report.mode).toBe('incremental');
    const [, , resumedRun] = await billRuns();
    expect(resumedRun?.since?.toISOString()).toBe(expectedSince.toISOString());
  });

  it('a 429 that persists across the minute-window wait is the server-daily-quota stop (M1-13)', async () => {
    const endpoint = 'GET https://v3.openstates.org/bills?jurisdiction=x&page=1';
    const initial = await run({ full: true });
    const watermark = initial.report.bills.watermark;
    const { report } = await run(
      { full: true },
      {
        failAtRequest: {
          number: 3,
          // What the client throws once its minute-window retry is refused too.
          error: new OpenStatesRateLimitPersistedError({
            endpoint,
            waitedMs: 61_000,
            cause: new HttpRetryExhaustedError({
              endpoint,
              reason: 'max-attempts',
              attempts: [
                {
                  attempt: 1,
                  startedAt: NOW,
                  durationMs: 5,
                  outcome: { kind: 'status', status: 429, retryAfterMs: null },
                  delayBeforeNextMs: null,
                },
              ],
            }),
          }),
        },
      },
    );
    expect(report.exitCode).toBe(75);
    expect(report.stop).toEqual({ kind: 'server-daily-quota', endpoint });
    expect(report.bills.status).toBe('stopped');
    const [, stoppedRun] = await billRuns();
    expect(stoppedRun).toMatchObject({ status: 'failed', watermark: null });
    expect(stoppedRun?.error).toBe(
      `OPENSTATES_QUOTA_STOP: server-daily-quota on ${endpoint}; resets at ${report.budget.resetsAt}`,
    );
    // The next run resumes from the last successful watermark.
    const resumed = await run({});
    expect(resumed.report.mode).toBe('incremental');
    const [, , resumedRun] = await billRuns();
    expect(resumedRun?.since?.toISOString()).toBe(
      new Date(Date.parse(watermark ?? '') - 86_400_000).toISOString(),
    );
  });

  it('an incomplete roster deactivates nobody, fails the people step, still loads bills, and exits 1', async () => {
    await run({ full: true });
    const { report } = await run(
      { full: true },
      { currentPeople: SMALL_ROSTER.slice(0, 12), claimedPeopleTotal: SMALL_ROSTER.length },
    );
    expect(report.exitCode).toBe(1);
    expect(report.people.status).toBe('failed');
    expect(report.people.error).toMatch(/^OPENSTATES_ROSTER_INCOMPLETE: /);
    expect(report.bills.status).toBe('succeeded');
    const active = await database.db
      .select()
      .from(legislators)
      .where(eq(legislators.isActive, true));
    expect(active).toHaveLength(SMALL_ROSTER.length);
  });

  it('two legislators claiming one person id: the id is dropped, reported and never hydrated; the run continues', async () => {
    const [claimed, claimant, ...others] = SMALL_ROSTER;
    if (claimed === undefined || claimant === undefined) {
      throw new Error('roster too small');
    }
    // Synthetic upstream bug: a second person lists the first one's id as a merged-away id.
    const roster = [
      claimed,
      {
        ...claimant,
        other_identifiers: [
          ...claimant.other_identifiers,
          { identifier: claimed.id, scheme: 'openstates' },
        ],
      },
      ...others,
    ];
    const { report, peopleQueries } = await run({ full: true }, { currentPeople: roster });
    expect(report.bills.status).toBe('succeeded');
    expect(report.exitCode).toBe(0);
    expect(report.bills.counts).toMatchObject({ failed: 0, personIdConflicts: 1 });
    const hydrated = peopleQueries().flatMap((query) => (query.kind === 'ids' ? query.ids : []));
    expect(hydrated.length).toBeGreaterThan(0);
    expect(hydrated).not.toContain(claimed.id);
    const [billsRun] = await billRuns();
    expect(billsRun?.counts).toMatchObject({ personIdConflicts: 1 });
  });

  it('a bill listing a roll call already live under another bill is a load-conflict; the run continues', async () => {
    const [firstPage, secondPage] = [recordedBills('session-1'), recordedBills('session-2')];
    const rollCall39 = firstPage
      .find((bill) => bill.identifier === 'SB 246')
      ?.votes.find((vote) => vote.sources.some((source) => source.url.endsWith('SB0246.39_S.pdf')));
    if (rollCall39 === undefined) {
      throw new Error('SB 246 has Senate roll call 39');
    }
    // Synthetic upstream mix-up: SB 172 (page 2) also lists SB 246's roll call 39 (page 1).
    const pages = [
      firstPage,
      secondPage.map((bill) =>
        bill.identifier === 'SB 172' ? { ...bill, votes: [...bill.votes, rollCall39] } : bill,
      ),
    ];
    const { report } = await run(
      { full: true },
      { bills: (query) => (query.kind === 'session' ? pages : [[]]) },
    );
    expect(report.bills.status).toBe('succeeded');
    expect(report.bills.counts).toMatchObject({ fetched: 6, inserted: 5, failed: 1 });
    expect(report.failures).toEqual([
      expect.objectContaining({
        kind: 'load-conflict',
        identifier: 'SB 172',
        message: expect.stringMatching(/^OPENSTATES_VOTE_KEY_CONFLICT: .*in:2026:senate:rc:39/),
      }),
    ]);
  });

  /** The first two recorded pages with SB 67's roll call attributed to no chamber (synthetic). */
  function pagesWithBrokenSb67() {
    const [firstPage, secondPage] = [recordedBills('session-1'), recordedBills('session-2')];
    const sb67 = firstPage.find((bill) => bill.identifier === 'SB 67');
    if (sb67 === undefined) {
      throw new Error('SB 67 is on the first recorded page');
    }
    // Synthetic: SB 67's roll call is attributed to no chamber, which fails the whole bill.
    const brokenPages = [
      firstPage.map((bill) =>
        bill === sb67
          ? {
              ...bill,
              votes: bill.votes.map((vote) => ({
                ...vote,
                organization: { ...vote.organization, classification: 'executive' },
              })),
            }
          : bill,
      ),
      secondPage,
    ];
    const newest = firstPage.find((bill) => bill.identifier === 'SB 246')?.updated_at;
    return { sb67, brokenPages, newest };
  }

  it('a failed bill holds the watermark at its updated_at, so the next default window loads it once fixed', async () => {
    const { sb67, brokenPages, newest } = pagesWithBrokenSb67();
    // Two days after SB 67's update: within the 7-day hold cap (M1-08 P1).
    const withinCap = Date.parse(sb67.updated_at) + 2 * 86_400_000;
    const first = await run(
      { full: true },
      { bills: (query) => (query.kind === 'session' ? brokenPages : [[]]) },
      { now: new Date(withinCap).toISOString() },
    );
    expect(first.report.bills.counts).toMatchObject({
      failed: 1,
      failedByKind: { 'vote-chamber': 1 },
    });
    expect(first.report.bills.counts).not.toHaveProperty('holdsExpired');
    expect(first.report.failures).toEqual([
      expect.objectContaining({ identifier: 'SB 67', kind: 'vote-chamber' }),
    ]);
    // Held at SB 67's updated_at, not advanced to the newest bill seen (SB 246).
    expect(first.report.bills.watermark).toBe(sb67.updated_at);

    const second = await run({}, {}, { now: new Date(withinCap + 3_600_000).toISOString() });
    expect(second.report.mode).toBe('incremental');
    const [, secondRun] = await billRuns();
    expect(secondRun?.since?.toISOString()).toBe(
      new Date(Date.parse(sb67.updated_at) - 86_400_000).toISOString(),
    );
    expect(second.report.bills.counts).toMatchObject({ failed: 0 });
    expect(second.report.bills.watermark).toBe(newest);
  });

  it('a failed bill older than the 7-day cap does not hold the watermark: logged, counted, retried by --full (P1)', async () => {
    const { sb67, brokenPages, newest } = pagesWithBrokenSb67();
    // NOW (27 Sep) is months after SB 67's update: the hold expires at once.
    const first = await run(
      { full: true },
      { bills: (query) => (query.kind === 'session' ? brokenPages : [[]]) },
    );
    expect(Date.parse(NOW) - Date.parse(sb67.updated_at)).toBeGreaterThan(7 * 86_400_000);
    expect(first.report.bills.counts).toMatchObject({
      failed: 1,
      holdsExpired: 1,
      failedByKind: { 'vote-chamber': 1 },
    });
    expect(first.report.bills.watermark).toBe(newest);
    const [firstRun] = await billRuns();
    expect(firstRun?.counts).toMatchObject({
      holdsExpired: 1,
      failedByKind: { 'vote-chamber': 1 },
    });

    // The next --full rescan loads it once upstream is fixed.
    const rescan = await run({ full: true });
    expect(rescan.report.bills.counts).toMatchObject({ failed: 0 });
    expect(rescan.report.bills.counts).not.toHaveProperty('failedByKind');
  });

  it('a bad bulk file fails before any Open States request (exit 1, nothing written)', async () => {
    const notAZip = join(tmpdir(), `m1-06-not-a-zip-${process.pid}.zip`);
    writeFileSync(notAZip, 'this is not a zip archive');
    const { report, requests } = await run({ fromBulk: notAZip });
    expect(report.exitCode).toBe(1);
    expect(report.bills.error).toMatch(/^OPENSTATES_BULK_ARCHIVE_INVALID: /);
    expect(requests()).toBe(0);
    expect(await database.db.select().from(ingestRuns)).toEqual([]);
  });

  it('--session must match the bulk archive’s session', async () => {
    const { report, requests } = await run({
      fromBulk: BULK_TRIMMED_ARCHIVE_PATH,
      session: '2025',
    });
    expect(report.exitCode).toBe(1);
    expect(report.bills.error).toMatch(/^OPENSTATES_BULK_SESSION_MISMATCH: /);
    expect(requests()).toBe(0);
  });
});
