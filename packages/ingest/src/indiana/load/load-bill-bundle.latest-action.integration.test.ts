/**
 * M2-18 U1 (AC2) for Indiana: recorded HB 1001 (2026), whose actions are not in date order. The bill
 * shows its newest-dated action; when upstream drops that action it is marked removed and the bill
 * shows the previous one; when it comes back it is restored and shown again. The loader's SQL
 * re-check corrects (and reports) a mapper value that disagrees with the rule.
 */
import { billActions, bills, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import type { BillBundle } from '../map/map-bill.js';
import { bundleOf, readSession2026Id } from '../test-support/bill-bundles.js';
import { recordedDigestEdgeBill } from '../test-support/recorded-fixtures.js';
import { type BillLoadOutcome, loadBillBundle } from './load-bill-bundle.js';
import { readExistingBillState } from './read-existing-bill-state.js';

const access = useTestDatabase();
let sessionId = '';

beforeEach(async () => {
  await seedAll(access.db);
  sessionId = await readSession2026Id(access.db);
});

const HB1001 = recordedDigestEdgeBill('HB 1001');
/** "Signed by the Governor", 2026-03-04: the newest action (orders 22 and 24 share the date). */
const GOVERNOR_ORDER = 24;

function withoutAction(bill: OpenStatesBillDto, order: number): OpenStatesBillDto {
  return { ...bill, actions: bill.actions.filter((action) => action.order !== order) };
}

async function load(bundle: BillBundle): Promise<BillLoadOutcome> {
  return loadBillBundle(
    access.db,
    bundle,
    await readExistingBillState(access.db, bundle.bill.sourceId),
  );
}

async function storedBill(): Promise<{ readonly on: string | null; readonly text: string | null }> {
  const [row] = await access.db
    .select({ on: bills.latestActionOn, text: bills.latestActionText })
    .from(bills)
    .where(and(eq(bills.source, 'openstates'), eq(bills.sourceId, HB1001.id)));
  if (row === undefined) {
    throw new Error('HB 1001 not loaded');
  }
  return row;
}

async function governorActionRemovedAt(): Promise<Date | null> {
  const [row] = await access.db
    .select({ removedAt: billActions.removedAt })
    .from(billActions)
    .innerJoin(bills, eq(bills.id, billActions.billId))
    .where(
      and(eq(bills.sourceId, HB1001.id), eq(billActions.sourceKey, `order:${GOVERNOR_ORDER}`)),
    );
  if (row === undefined) {
    throw new Error('the Governor action was never stored');
  }
  return row.removedAt;
}

describe('loadBillBundle: latest action follows the live actions (M2-18 AC2, recorded HB 1001)', () => {
  it('shows the newest action, moves back when it is removed, and returns when it is restored', async () => {
    const first = await load(bundleOf(HB1001, sessionId));
    expect(first.latestActionCorrected).toBe(false);
    expect(await storedBill()).toEqual({ on: '2026-03-04', text: 'Signed by the Governor' });

    const dropped = await load(bundleOf(withoutAction(HB1001, GOVERNOR_ORDER), sessionId));
    expect(dropped.actions.removed).toBe(1);
    expect(dropped.latestActionCorrected).toBe(false);
    expect(await governorActionRemovedAt()).not.toBeNull();
    expect(await storedBill()).toEqual({ on: '2026-03-04', text: 'Public Law 73' });

    const restored = await load(bundleOf(HB1001, sessionId));
    expect(restored.actions.restored).toBe(1);
    expect(restored.latestActionCorrected).toBe(false);
    expect(await governorActionRemovedAt()).toBeNull();
    expect(await storedBill()).toEqual({ on: '2026-03-04', text: 'Signed by the Governor' });
  });

  it('the SQL re-check corrects a mapper value that disagrees with the rule, and says so', async () => {
    const bundle = bundleOf(HB1001, sessionId);
    // What the pre-M2-18 mapper wrote: the last action by order.
    const lastByOrder: BillBundle = {
      ...bundle,
      bill: {
        ...bundle.bill,
        latestActionOn: '2026-02-27',
        latestActionText: 'Signed by the President Pro Tempore',
      },
    };
    const outcome = await load(lastByOrder);
    expect(outcome.latestActionCorrected).toBe(true);
    expect(await storedBill()).toEqual({ on: '2026-03-04', text: 'Signed by the Governor' });
  });
});
