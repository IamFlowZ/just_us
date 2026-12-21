/**
 * M2-18 U1 against Postgres: the SQL rule equals `selectLatestAction` on the same sets, a removed
 * action moves the bill's latest action back, and an unchanged bill is not rewritten.
 */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { bills } from '../schema/legislation.js';
import { seedAll } from '../seed/index.js';
import { singleRow } from '../testing/rows.js';
import {
  findSessionId,
  insertTestBill,
  replaceTestBillActions,
  type TestBillActionInput,
} from '../testing/test-rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import {
  LATEST_ACTION_TIE_BREAKS,
  readLatestActionDrift,
  recomputeLatestActions,
  selectLatestAction,
} from './latest-action.js';

const testDatabase = useTestDatabase();

/** The source insertTestBill writes. */
const TEST_SOURCE = 'manual';

let sessionId = '';
let billNumber = 0;

beforeEach(async () => {
  await seedAll(testDatabase.db);
  sessionId = await findSessionId(testDatabase.db, 'state', '2026');
});

async function createBill(latest?: { on: string; text: string }): Promise<string> {
  billNumber += 1;
  return insertTestBill(testDatabase.db, {
    sessionId,
    level: 'state',
    chamber: 'house',
    billType: 'HB',
    number: billNumber,
    identifier: `HB ${billNumber}`,
    slug: `hb-${billNumber}-2026`,
    title: `Test bill ${billNumber}`,
    latestActionOn: latest?.on ?? null,
    latestActionText: latest?.text ?? null,
  });
}

async function storedLatest(billId: string): Promise<{
  readonly on: string | null;
  readonly text: string | null;
  readonly updatedAt: Date;
}> {
  const rows = await testDatabase.db
    .select({
      on: bills.latestActionOn,
      text: bills.latestActionText,
      updatedAt: bills.updatedAt,
    })
    .from(bills)
    .where(eq(bills.id, billId));
  return singleRow(rows, `bill ${billId}`);
}

function entry(
  sequence: number,
  actedOn: string,
  sourceKey = `order:${sequence}`,
): TestBillActionInput {
  return { sequence, actedOn, sourceKey, description: `${sourceKey} on ${actedOn}` };
}

/** Six sets covering date order, same-day ties both ways, key ties, and a single action. */
const GENERATED_SETS: ReadonlyArray<ReadonlyArray<TestBillActionInput>> = [
  [entry(1, '2026-01-06'), entry(2, '2026-01-07'), entry(3, '2026-01-08')],
  [entry(1, '2026-03-04'), entry(2, '2026-02-27'), entry(3, '2026-01-06')],
  [entry(1, '2026-05-29'), entry(2, '2026-05-29'), entry(3, '2026-05-01')],
  [entry(4, '2026-02-02', 'b'), entry(4, '2026-02-02', 'B'), entry(4, '2026-02-02', 'a')],
  [entry(7, '2026-04-01')],
  [entry(10, '2026-04-10'), entry(2, '2026-04-10'), entry(5, '2026-04-10'), entry(1, '2026-04-09')],
];

describe('recomputeLatestActions and readLatestActionDrift (M2-18 U1)', () => {
  it.each(LATEST_ACTION_TIE_BREAKS)(
    'SQL ≡ selectLatestAction on every generated set (%s)',
    async (tieBreak) => {
      for (const set of GENERATED_SETS) {
        const billId = await createBill();
        await replaceTestBillActions(testDatabase.db, billId, set);
        await recomputeLatestActions(testDatabase.db, {
          tieBreak,
          scope: { kind: 'bill', billId },
        });
        const expected = selectLatestAction(set, tieBreak);
        const stored = await storedLatest(billId);
        expect({ on: stored.on, text: stored.text }).toEqual({
          on: expected?.actedOn,
          text: expected?.description,
        });
      }
    },
  );

  it('a removed newest action moves the latest action back; a second call changes nothing', async () => {
    const billId = await createBill();
    const older = entry(1, '2026-01-06');
    const newest = entry(2, '2026-02-01');
    await replaceTestBillActions(testDatabase.db, billId, [older, newest]);
    const first = await recomputeLatestActions(testDatabase.db, {
      tieBreak: 'highest-sequence',
      scope: { kind: 'bill', billId },
    });
    expect(first).toEqual({ billsWithLiveActions: 1, changed: 1 });
    expect(await storedLatest(billId)).toMatchObject({
      on: newest.actedOn,
      text: newest.description,
    });

    // Upstream drops the newest action: replaceChildSet marks it removed_at.
    await replaceTestBillActions(testDatabase.db, billId, [older]);
    const moved = await recomputeLatestActions(testDatabase.db, {
      tieBreak: 'highest-sequence',
      scope: { kind: 'bill', billId },
    });
    expect(moved).toEqual({ billsWithLiveActions: 1, changed: 1 });
    const afterRemoval = await storedLatest(billId);
    expect(afterRemoval).toMatchObject({ on: older.actedOn, text: older.description });

    const again = await recomputeLatestActions(testDatabase.db, {
      tieBreak: 'highest-sequence',
      scope: { kind: 'bill', billId },
    });
    expect(again).toEqual({ billsWithLiveActions: 1, changed: 0 });
    expect((await storedLatest(billId)).updatedAt).toEqual(afterRemoval.updatedAt);
  });

  it('leaves a bill with no live action as written', async () => {
    const billId = await createBill({ on: '2026-01-01', text: 'From the listing' });
    await replaceTestBillActions(testDatabase.db, billId, [entry(1, '2026-01-02')]);
    await replaceTestBillActions(testDatabase.db, billId, []);
    const result = await recomputeLatestActions(testDatabase.db, {
      tieBreak: 'lowest-sequence',
      scope: { kind: 'bill', billId },
    });
    expect(result).toEqual({ billsWithLiveActions: 0, changed: 0 });
    expect(await storedLatest(billId)).toMatchObject({
      on: '2026-01-01',
      text: 'From the listing',
    });
  });

  it('source scope: the drift read counts and names drifted bills, and the recompute fixes exactly those', async () => {
    const drifted = await createBill({ on: '2026-01-01', text: 'stale' });
    await replaceTestBillActions(testDatabase.db, drifted, [entry(1, '2026-01-05')]);
    const current = await createBill({ on: '2026-01-05', text: 'order:1 on 2026-01-05' });
    await replaceTestBillActions(testDatabase.db, current, [entry(1, '2026-01-05')]);
    const withoutActions = await createBill({ on: '2026-01-01', text: 'partial' });
    const currentBefore = await storedLatest(current);

    const drift = await readLatestActionDrift(testDatabase.db, {
      tieBreak: 'highest-sequence',
      scope: { kind: 'source', source: TEST_SOURCE },
      exampleLimit: 5,
    });
    expect(drift).toEqual({
      billsWithLiveActions: 2,
      drifted: 1,
      exampleSlugs: [`hb-${billNumber - 2}-2026`],
    });
    // The read wrote nothing.
    expect(await storedLatest(drifted)).toMatchObject({ on: '2026-01-01', text: 'stale' });

    const repaired = await recomputeLatestActions(testDatabase.db, {
      tieBreak: 'highest-sequence',
      scope: { kind: 'source', source: TEST_SOURCE },
    });
    expect(repaired).toEqual({ billsWithLiveActions: 2, changed: 1 });
    expect((await storedLatest(current)).updatedAt).toEqual(currentBefore.updatedAt);
    expect(await storedLatest(withoutActions)).toMatchObject({ text: 'partial' });
    expect(
      await readLatestActionDrift(testDatabase.db, {
        tieBreak: 'highest-sequence',
        scope: { kind: 'source', source: TEST_SOURCE },
        exampleLimit: 5,
      }),
    ).toEqual({ billsWithLiveActions: 2, drifted: 0, exampleSlugs: [] });
  });

  it('a source scope never touches another source', async () => {
    const billId = await createBill({ on: '2026-01-01', text: 'stale' });
    await replaceTestBillActions(testDatabase.db, billId, [entry(1, '2026-01-05')]);
    expect(
      await recomputeLatestActions(testDatabase.db, {
        tieBreak: 'highest-sequence',
        scope: { kind: 'source', source: 'openstates' },
      }),
    ).toEqual({ billsWithLiveActions: 0, changed: 0 });
    expect(await storedLatest(billId)).toMatchObject({ text: 'stale' });
  });

  it('example slugs respect the limit and are ordered by slug', async () => {
    for (let index = 0; index < 3; index += 1) {
      const billId = await createBill({ on: '2026-01-01', text: 'stale' });
      await replaceTestBillActions(testDatabase.db, billId, [entry(1, '2026-01-05')]);
    }
    const drift = await readLatestActionDrift(testDatabase.db, {
      tieBreak: 'lowest-sequence',
      scope: { kind: 'source', source: TEST_SOURCE },
      exampleLimit: 2,
    });
    expect(drift.drifted).toBe(3);
    expect(drift.exampleSlugs).toEqual([...drift.exampleSlugs].sort());
    expect(drift.exampleSlugs).toHaveLength(2);
  });
});
