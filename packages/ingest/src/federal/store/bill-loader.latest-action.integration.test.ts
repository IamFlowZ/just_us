/**
 * M2-18 U1 (AC2) for federal hydration: recorded H.R. 1 (detail + /actions). The stored latest
 * action equals the detail's own `latestAction`; re-hydrated with the newest action left out, that
 * action is marked removed and the bill shows the next one by the lowest-sequence rule.
 */
import { billActions, bills, selectLatestAction } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { BillKey } from '../bill-types.js';
import { mapHydratedBill } from '../mappers/bill-detail-mapper.js';
import { seedReferenceData } from '../testing/federal-database.js';
import { readHydrationBundle } from '../testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { loadHydratedBill } from './bill-loader.js';
import { createDatabaseFederalWriter } from './federal-writer.js';

const database = useIsolatedTestDatabase();
const HR_1: BillKey = { congress: 119, type: 'hr', number: 1 };

async function storedLatest(): Promise<{
  readonly on: string | null;
  readonly text: string | null;
}> {
  const [row] = await database.db
    .select({ on: bills.latestActionOn, text: bills.latestActionText })
    .from(bills)
    .where(and(eq(bills.source, 'congress_gov'), eq(bills.sourceId, '119-hr-1')));
  if (row === undefined) {
    throw new Error('H.R. 1 not loaded');
  }
  return row;
}

describe('loadHydratedBill: latest action follows the live actions (M2-18 AC2, recorded H.R. 1)', () => {
  it('equals the API latestAction, and moves to the next action by the rule when the newest is removed', async () => {
    await seedReferenceData(database.db);
    const writer = createDatabaseFederalWriter(database.db);
    const context = {
      sessionId: await writer.ensureCongressSession(119),
      legislatorIds: new Map<string, string>(),
      stateCode: 'IN',
    };
    const bundle = await readHydrationBundle(HR_1);
    const record = mapHydratedBill(bundle, context);
    const first = await loadHydratedBill(database.db, record);
    expect(first.latestActionCorrected).toBeUndefined();
    expect(await storedLatest()).toEqual({
      on: bundle.detail.value.latestAction?.actionDate,
      text: bundle.detail.value.latestAction?.text,
    });

    const newest = selectLatestAction(record.actions, 'lowest-sequence');
    if (newest === undefined) {
      throw new Error('fixture invariant: H.R. 1 has actions');
    }
    const reduced = mapHydratedBill(
      { ...bundle, actions: bundle.actions.filter((_, index) => index !== newest.sequence - 1) },
      context,
    );
    const next = selectLatestAction(reduced.actions, 'lowest-sequence');
    if (next === undefined) {
      throw new Error('fixture invariant: H.R. 1 has more than one action');
    }
    const second = await loadHydratedBill(database.db, reduced);
    expect(second.removed).toBe(1);
    expect(second.latestActionCorrected).toBeUndefined();
    expect(await storedLatest()).toEqual({ on: next.actedOn, text: next.description });

    const [removedRow] = await database.db
      .select({ removedAt: billActions.removedAt })
      .from(billActions)
      .where(eq(billActions.sourceKey, newest.sourceKey));
    expect(removedRow?.removedAt).not.toBeNull();
  });
});
