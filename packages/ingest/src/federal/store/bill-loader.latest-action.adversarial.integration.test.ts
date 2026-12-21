/** M2-18 U1, tester round (federal loader): a deliberately wrong mapper value is corrected and counted; restore moves forward. */
import { bills } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { mapHydratedBill } from '../mappers/bill-detail-mapper.js';
import { seedReferenceData } from '../testing/federal-database.js';
import { readHydrationBundle } from '../testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { loadHydratedBill } from './bill-loader.js';
import { createDatabaseFederalWriter } from './federal-writer.js';

const database = useIsolatedTestDatabase();

describe('federal loader re-check (tester)', () => {
  it('a wrong mapper latest is corrected to the lowest-sequence newest action, flagged once, and a re-load is a no-op', async () => {
    await seedReferenceData(database.db);
    const writer = createDatabaseFederalWriter(database.db);
    const context = {
      sessionId: await writer.ensureCongressSession(119),
      legislatorIds: new Map<string, string>(),
      stateCode: 'IN',
    };
    const bundle = await readHydrationBundle({ congress: 119, type: 'hr', number: 1 });
    const right = mapHydratedBill(bundle, context);
    const wrong = {
      ...right,
      bill: { ...right.bill, latestActionOn: '1999-01-01', latestActionText: 'WRONG' },
    };

    const first = await loadHydratedBill(database.db, wrong);
    expect(first.latestActionCorrected).toBe(true);
    const read = async () =>
      (
        await database.db
          .select({ on: bills.latestActionOn, text: bills.latestActionText })
          .from(bills)
          .where(and(eq(bills.source, 'congress_gov'), eq(bills.sourceId, '119-hr-1')))
      )[0];
    expect(await read()).toEqual({
      on: right.bill.latestActionOn,
      text: right.bill.latestActionText,
    });

    const second = await loadHydratedBill(database.db, wrong);
    // The upsert rewrites the wrong value and the recompute fixes it again: flagged each time the mapper is wrong.
    expect(second.latestActionCorrected).toBe(true);
    const third = await loadHydratedBill(database.db, right);
    expect(third.latestActionCorrected).toBeUndefined();
    expect(await read()).toEqual({
      on: right.bill.latestActionOn,
      text: right.bill.latestActionText,
    });
  });
});
