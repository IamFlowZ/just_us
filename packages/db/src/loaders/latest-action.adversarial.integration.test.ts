/**
 * M2-18 U1, tester round: TypeScript and SQL must pick the same action for non-ASCII source keys,
 * and removal/restoration must move the latest action back and forward.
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
let sessionId = '';
let counter = 0;

beforeEach(async () => {
  await seedAll(testDatabase.db);
  sessionId = await findSessionId(testDatabase.db, 'state', '2026');
});

async function createBill(): Promise<string> {
  counter += 1;
  return insertTestBill(testDatabase.db, {
    sessionId,
    level: 'state',
    chamber: 'house',
    billType: 'HB',
    number: counter,
    identifier: `HB ${counter}`,
    slug: `hb-${counter}-2026`,
    title: `Test bill ${counter}`,
  });
}

async function stored(billId: string): Promise<{ on: string | null; text: string | null }> {
  const rows = await testDatabase.db
    .select({ on: bills.latestActionOn, text: bills.latestActionText })
    .from(bills)
    .where(eq(bills.id, billId));
  return singleRow(rows, 'bill');
}

const act = (sequence: number, actedOn: string, sourceKey: string): TestBillActionInput => ({
  sequence,
  actedOn,
  sourceKey,
  description: `text:${sourceKey}`,
});

/** Keys chosen so UTF-16 code-unit order, UTF-8 byte order and locale order can disagree. */
const BMP_KEYS = ['a', 'Z', 'é', 'z', 'ÿ', '～', 'ａ', 'order:10', 'order:9'];
const ASTRAL_KEYS = ['😀', '\u{10000}', '～', 'ａ'];

describe.each([
  ['BMP', BMP_KEYS],
  ['astral-vs-BMP (DEFECT: TS code-unit order vs SQL byte order)', ASTRAL_KEYS],
])('non-ASCII source_key tie-break parity, %s', (_label, KEYS) => {
  it.each(LATEST_ACTION_TIE_BREAKS)(
    'every pair of keys on the same day and sequence agrees (%s)',
    async (tieBreak) => {
      const disagreements: string[] = [];
      for (const left of KEYS) {
        for (const right of KEYS) {
          if (left >= right) continue;
          const set = [act(1, '2026-02-02', left), act(1, '2026-02-02', right)];
          const billId = await createBill();
          await replaceTestBillActions(testDatabase.db, billId, set);
          await recomputeLatestActions(testDatabase.db, {
            tieBreak,
            scope: { kind: 'bill', billId },
          });
          const sql = (await stored(billId)).text;
          const ts = selectLatestAction(set, tieBreak)?.description;
          if (sql !== ts)
            disagreements.push(`${JSON.stringify([left, right])}: sql=${sql} ts=${ts}`);
        }
      }
      expect(disagreements).toEqual([]);
    },
    60_000,
  );
});

describe('removed and restored actions', () => {
  it('removal moves latest back, restoration moves it forward; drift reads zero after each recompute', async () => {
    const billId = await createBill();
    const older = act(1, '2026-01-10', 'order:1');
    const newer = act(2, '2026-03-10', 'order:2');
    const scope = { kind: 'bill', billId } as const;
    await replaceTestBillActions(testDatabase.db, billId, [older, newer]);
    await recomputeLatestActions(testDatabase.db, { tieBreak: 'highest-sequence', scope });
    expect((await stored(billId)).on).toBe('2026-03-10');

    await replaceTestBillActions(testDatabase.db, billId, [older]);
    expect(
      await readLatestActionDrift(testDatabase.db, {
        tieBreak: 'highest-sequence',
        scope,
        exampleLimit: 3,
      }),
    ).toMatchObject({ drifted: 1 });
    await recomputeLatestActions(testDatabase.db, { tieBreak: 'highest-sequence', scope });
    expect((await stored(billId)).on).toBe('2026-01-10');

    await replaceTestBillActions(testDatabase.db, billId, [older, newer]);
    await recomputeLatestActions(testDatabase.db, { tieBreak: 'highest-sequence', scope });
    expect(await stored(billId)).toEqual({ on: '2026-03-10', text: 'text:order:2' });
    expect(
      await readLatestActionDrift(testDatabase.db, {
        tieBreak: 'highest-sequence',
        scope,
        exampleLimit: 3,
      }),
    ).toMatchObject({ drifted: 0, billsWithLiveActions: 1 });
  });

  it('all actions removed: the bill keeps its last value (no live action), and is not counted', async () => {
    const billId = await createBill();
    const scope = { kind: 'bill', billId } as const;
    await replaceTestBillActions(testDatabase.db, billId, [act(1, '2026-01-10', 'order:1')]);
    await recomputeLatestActions(testDatabase.db, { tieBreak: 'highest-sequence', scope });
    await replaceTestBillActions(testDatabase.db, billId, []);
    const result = await recomputeLatestActions(testDatabase.db, {
      tieBreak: 'highest-sequence',
      scope,
    });
    expect(result).toEqual({ billsWithLiveActions: 0, changed: 0 });
    expect((await stored(billId)).on).toBe('2026-01-10');
  });
});
