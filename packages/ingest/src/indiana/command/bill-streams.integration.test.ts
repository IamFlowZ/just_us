import { ingestRuns, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import type { OpenStatesBillsQuery } from '../client/urls.js';
import { createFakeOpenStates, type FakeOpenStates } from '../test-support/fake-open-states.js';
import { type HarnessRunOptions, runHarnessedIngest } from '../test-support/ingest-harness.js';
import { recordedBills, recordedRosterSlice } from '../test-support/recorded-fixtures.js';

const NOW = '2026-09-27T23:30:00.000Z';
const BILLS_SCOPE = 'indiana:bills:2026';
const SMALL_ROSTER_MINIMUM = 10;

/** The recorded incremental pages: U = [SB 179, SB 2], A = [SB 179, SB 80]. */
function incrementalPages(query: OpenStatesBillsQuery): readonly (readonly OpenStatesBillDto[])[] {
  switch (query.kind) {
    case 'updated-since':
      return [recordedBills('updated-since')];
    case 'action-since':
      return [recordedBills('action-since')];
    case 'session':
      return [recordedBills('session-1'), recordedBills('session-2')];
    case 'identifiers':
      return [
        recordedBills('updated-since').filter((bill) =>
          query.identifiers.includes(bill.identifier),
        ),
      ];
  }
}

describe('ingest indiana bill streams, watermarks and request accounting (fake client)', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  // Each run starts one minute after the previous one, as consecutive CLI runs would.
  let runNumber = 0;

  /**
   * The streams and watermarks do not depend on the roster, so these runs use a 20-member slice
   * (and no one to hydrate) unless `fullRoster`: the request-accounting test needs the real one.
   */
  async function run(
    flags: HarnessRunOptions['flags'],
    bills: (
      query: OpenStatesBillsQuery,
    ) => readonly (readonly OpenStatesBillDto[])[] = incrementalPages,
    fullRoster = false,
  ) {
    let fake: FakeOpenStates | undefined;
    runNumber += 1;
    const result = await runHarnessedIngest(database.db, {
      now: new Date(Date.parse(NOW) + runNumber * 60_000).toISOString(),
      flags,
      ...(fullRoster ? {} : { minimumRosterSize: SMALL_ROSTER_MINIMUM }),
      openStates: (meter) => {
        fake = createFakeOpenStates(
          meter,
          fullRoster
            ? { bills }
            : { bills, currentPeople: recordedRosterSlice(20), knownPeople: [] },
        );
        return fake.client;
      },
    });
    if (fake === undefined) {
      throw new Error('the fake client was never created');
    }
    return { ...result, fake };
  }

  async function billRuns() {
    return database.db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, BILLS_SCOPE))
      .orderBy(asc(ingestRuns.startedAt));
  }

  it('--since reads updated_since ∪ action_since, loads a bill in both once, and a watermark drives the next runs', async () => {
    const first = await run({ since: '2026-09-21' });
    expect(first.fake.billQueries()).toEqual([
      {
        kind: 'updated-since',
        session: '2026',
        updatedSince: new Date('2026-09-21T00:00:00.000Z'),
      },
      // 00:00 UTC on Sept 21 is still Sept 20 in Indianapolis.
      { kind: 'action-since', session: '2026', actionSince: '2026-09-20' },
    ]);
    expect(first.report.bills.counts).toMatchObject({
      fetched: 4,
      duplicatesInRun: 1,
      inserted: 3,
      failed: 0,
    });
    const updatedAts = [...recordedBills('updated-since'), ...recordedBills('action-since')].map(
      (bill) => bill.updated_at,
    );
    const expectedWatermark = updatedAts.sort().at(-1);
    expect(first.report.bills.watermark).toBe(expectedWatermark);
    const [firstRun] = await billRuns();
    expect(firstRun).toMatchObject({
      status: 'succeeded',
      since: new Date('2026-09-21T00:00:00.000Z'),
    });

    // No flag: the last successful watermark minus one day; nothing new keeps the watermark.
    const quiet = await run({}, () => [[]]);
    const watermark = new Date(expectedWatermark ?? '');
    const since = new Date(watermark.getTime() - 86_400_000);
    expect(quiet.report.mode).toBe('incremental');
    expect(quiet.fake.billQueries()[0]).toEqual({
      kind: 'updated-since',
      session: '2026',
      updatedSince: since,
    });
    expect(quiet.report.bills.watermark).toBe(expectedWatermark);

    // --full ignores the watermark and rescans the session; the watermark is max(previous, seen).
    const full = await run({ full: true });
    expect(full.fake.billQueries()).toEqual([{ kind: 'session', session: '2026' }]);
    const sessionLatest = [...recordedBills('session-1'), ...recordedBills('session-2')]
      .map((bill) => bill.updated_at)
      .sort()
      .at(-1);
    const afterFull = [expectedWatermark ?? '', sessionLatest ?? ''].sort().at(-1);
    expect(full.report.bills.watermark).toBe(afterFull);

    // --bill refreshes specific bills and carries the watermark forward.
    const targeted = await run({ bill: ['SB2'] });
    expect(targeted.fake.billQueries()).toEqual([
      { kind: 'identifiers', session: '2026', identifiers: ['SB 2'] },
    ]);
    expect(targeted.report.bills.watermark).toBe(afterFull);
    const runs = await billRuns();
    expect(runs.map((row) => row.since?.toISOString() ?? null)).toEqual([
      '2026-09-21T00:00:00.000Z',
      since.toISOString(),
      null,
      null,
    ]);
  });

  it('with no watermark the first run is a full scan', async () => {
    const { report, fake } = await run({});
    expect(report.mode).toBe('full');
    expect(fake.billQueries()).toEqual([{ kind: 'session', session: '2026' }]);
    expect(report.bills.counts).toMatchObject({ fetched: 6, inserted: 6 });
  });

  it('a 47-page 2026 backfill fits the default tier: sessions + people + bills + hydration ≤ 55 requests', async () => {
    const pool = [
      ...recordedBills('session-1'),
      ...recordedBills('session-2'),
      ...recordedBills('identifiers'),
    ];
    const pages = Array.from({ length: 47 }, (_, index) => {
      const bill = pool[index];
      return bill === undefined ? [] : [bill];
    });
    const { report, fake } = await run({ full: true }, () => pages, true);
    expect(report.exitCode).toBe(0);
    expect(report.bills.counts).toMatchObject({ fetched: 9, inserted: 9, peopleHydrated: 1 });
    // 1 jurisdiction + 4 people pages + 47 bills pages + 1 hydration batch.
    expect(fake.requests()).toBe(53);
    expect(report.budget.usedThisRun).toBe(53);
    expect(report.budget.usedThisRun).toBeLessThanOrEqual(55);
  });
});
