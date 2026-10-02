/**
 * M1-08 AC9 / P2 (tester): withdrawn cosponsorships count as known pairs. The federal discovery step
 * refreshes a bill when a member's list shows a (bill, role, member) pair the database does not hold
 * for a HYDRATED bill. From the design (§1.5 P2): a live sponsorship counts whether or not it is
 * withdrawn, so a withdrawn bill that the member's cosponsored list keeps showing forces no refresh on
 * every run; a removed sponsorship, a partial bill's sponsorship and another session's do not count.
 * Rows are written directly so each case is exact.
 */
import { bills, legislativeSessions, sponsorships } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadRecordedMembers, seedReferenceData } from '../testing/federal-database.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { createFederalReader } from './federal-reader.js';

const database = useIsolatedTestDatabase();
const HYDRATED_AT = new Date('2026-09-26T12:00:00Z');

async function sessionId(identifier: string): Promise<string> {
  const [row] = await database.db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, 'federal'), eq(legislativeSessions.identifier, identifier)),
    );
  if (row === undefined) {
    throw new Error(`no federal session ${identifier}`);
  }
  return row.id;
}

async function insertBill(input: {
  readonly number: number;
  readonly session: string;
  readonly hydrated: boolean;
  readonly source?: 'congress_gov' | 'openstates';
}): Promise<string> {
  const [row] = await database.db
    .insert(bills)
    .values({
      level: 'federal',
      source: input.source ?? 'congress_gov',
      sourceId: `${input.session}-hr-${input.number}`,
      sessionId: await sessionId(input.session),
      chamber: 'house',
      billType: 'hr',
      number: input.number,
      identifier: `H.R. ${input.number}`,
      slug: `hr-${input.number}-${input.session}`,
      title: `A bill ${input.number}`,
      detailFetchedAt: input.hydrated ? HYDRATED_AT : null,
    })
    .returning({ id: bills.id });
  if (row === undefined) {
    throw new Error('bill insert returned no row');
  }
  return row.id;
}

async function insertSponsorship(input: {
  readonly billId: string;
  readonly legislatorId: string;
  readonly sourceKey: string;
  readonly role: 'sponsor' | 'cosponsor';
  readonly withdrawnOn?: string;
  readonly removed?: boolean;
}): Promise<void> {
  await database.db.insert(sponsorships).values({
    billId: input.billId,
    legislatorId: input.legislatorId,
    sponsorName: 'Somebody',
    role: input.role,
    isPrimary: input.role === 'sponsor',
    sourceKey: input.sourceKey,
    withdrawnOn: input.withdrawnOn ?? null,
    removedAt: input.removed === true ? HYDRATED_AT : null,
  });
}

describe('FederalReader.hydratedIndianaPairs', () => {
  let ids = new Map<string, string>();
  let session119 = '';

  beforeEach(async () => {
    await seedReferenceData(database.db);
    ids = new Map(await loadRecordedMembers(database.db, ['B001307', 'M001233', 'S001188']));
    session119 = await sessionId('119');
  });

  function legislator(bioguide: string): string {
    const id = ids.get(bioguide);
    if (id === undefined) {
      throw new Error(`no legislator ${bioguide}`);
    }
    return id;
  }

  it('counts a live sponsorship whether or not it is withdrawn, and a dated or undated cosponsorship', async () => {
    const bill = await insertBill({ number: 9535, session: '119', hydrated: true });
    await insertSponsorship({
      billId: bill,
      legislatorId: legislator('B001307'),
      sourceKey: 'cosponsor:B001307:2026-06-30',
      role: 'cosponsor',
    });
    await insertSponsorship({
      billId: bill,
      legislatorId: legislator('M001233'),
      sourceKey: 'cosponsor:M001233:2026-06-30',
      role: 'cosponsor',
      withdrawnOn: '2026-07-22',
    });
    await insertSponsorship({
      billId: bill,
      legislatorId: legislator('S001188'),
      sourceKey: 'cosponsor:S001188:undated',
      role: 'cosponsor',
    });
    const pairs = await createFederalReader(database.db).hydratedIndianaPairs(session119);
    expect([...pairs].toSorted()).toEqual([
      '119-hr-9535|cosponsor|B001307',
      '119-hr-9535|cosponsor|M001233',
      '119-hr-9535|cosponsor|S001188',
    ]);
  });

  it('does not count a removed sponsorship (the pair is not known any more)', async () => {
    const bill = await insertBill({ number: 1, session: '119', hydrated: true });
    await insertSponsorship({
      billId: bill,
      legislatorId: legislator('B001307'),
      sourceKey: 'cosponsor:B001307:undated',
      role: 'cosponsor',
      removed: true,
    });
    await insertSponsorship({
      billId: bill,
      legislatorId: legislator('B001307'),
      sourceKey: 'sponsor:B001307',
      role: 'sponsor',
      withdrawnOn: '2026-08-01',
    });
    const pairs = await createFederalReader(database.db).hydratedIndianaPairs(session119);
    expect([...pairs]).toEqual(['119-hr-1|sponsor|B001307']);
  });

  it('counts hydrated bills only: a partial bill’s pairs are still to be completed', async () => {
    const partial = await insertBill({ number: 2, session: '119', hydrated: false });
    await insertSponsorship({
      billId: partial,
      legislatorId: legislator('B001307'),
      sourceKey: 'cosponsor:B001307:undated',
      role: 'cosponsor',
      withdrawnOn: '2026-08-01',
    });
    const pairs = await createFederalReader(database.db).hydratedIndianaPairs(session119);
    expect([...pairs]).toEqual([]);
  });

  it('is scoped to the session asked for', async () => {
    await database.db.insert(legislativeSessions).values({
      level: 'federal',
      identifier: '118',
      name: '118th Congress',
    });
    const other = await insertBill({ number: 3, session: '118', hydrated: true });
    await insertSponsorship({
      billId: other,
      legislatorId: legislator('B001307'),
      sourceKey: 'sponsor:B001307',
      role: 'sponsor',
    });
    const pairs = await createFederalReader(database.db).hydratedIndianaPairs(session119);
    expect([...pairs]).toEqual([]);
    const pairs118 = await createFederalReader(database.db).hydratedIndianaPairs(
      await sessionId('118'),
    );
    expect([...pairs118]).toEqual(['118-hr-3|sponsor|B001307']);
  });
});
