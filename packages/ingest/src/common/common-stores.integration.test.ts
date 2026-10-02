import { bills, legislativeSessions, legislatorIdentifiers, legislators } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { seedReferenceData } from '../federal/testing/federal-database.js';
import { FIXED_NOW } from '../federal/testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { withTryAdvisoryLock } from './advisory-lock.js';
import { insertBillIfAbsent } from './ensure-partial-bill.js';
import { IngestAlreadyRunningError } from './errors.js';
import { ensureLegislativeSession, findLegislativeSessionId } from './legislative-sessions.js';
import { loadLegislatorIdsByIdentifier } from './legislator-resolution.js';

const database = useIsolatedTestDatabase();
const LOCK_KEY = 0x4a55_0104;

describe('withTryAdvisoryLock', () => {
  it('fails fast while another session holds the lock, and releases it afterwards', async () => {
    const inner = await withTryAdvisoryLock(database.pool, LOCK_KEY, () =>
      withTryAdvisoryLock(database.pool, LOCK_KEY, () => Promise.resolve('unreachable')).catch(
        (error: unknown) => error,
      ),
    );
    expect(inner).toBeInstanceOf(IngestAlreadyRunningError);
    expect(await withTryAdvisoryLock(database.pool, LOCK_KEY, () => Promise.resolve('again'))).toBe(
      'again',
    );
  });

  it('surfaces the work’s own error and still releases the lock', async () => {
    await expect(
      withTryAdvisoryLock(database.pool, LOCK_KEY, () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    expect(await withTryAdvisoryLock(database.pool, LOCK_KEY, () => Promise.resolve(1))).toBe(1);
  });
});

describe('sessions, identifiers and partial bills', () => {
  it('ensures a session without rewriting the seeded row', async () => {
    await seedReferenceData(database.db);
    const seededId = await findLegislativeSessionId(database.db, 'federal', '119');
    const [before] = await database.db
      .select()
      .from(legislativeSessions)
      .where(eq(legislativeSessions.identifier, '119'));
    const id = await ensureLegislativeSession(database.db, {
      level: 'federal',
      identifier: '119',
      name: '119th Congress',
      classification: 'regular',
      startOn: '2025-01-03',
      endOn: '2027-01-03',
    });
    const [after] = await database.db
      .select()
      .from(legislativeSessions)
      .where(eq(legislativeSessions.identifier, '119'));
    expect(id).toBe(seededId);
    expect(after).toEqual(before);
    expect(await findLegislativeSessionId(database.db, 'federal', '120')).toBeNull();
  });

  it('resolves legislators by identifier scheme', async () => {
    const [legislator] = await database.db
      .insert(legislators)
      .values({
        level: 'federal',
        source: 'congress_gov',
        sourceId: 'B001299',
        slug: 'jim-banks',
        displayName: 'Jim Banks',
      })
      .returning({ id: legislators.id });
    await database.db.insert(legislatorIdentifiers).values([
      { legislatorId: legislator?.id ?? '', scheme: 'bioguide', value: 'B001299' },
      { legislatorId: legislator?.id ?? '', scheme: 'lis', value: 'S436' },
    ]);
    expect(
      Object.fromEntries(await loadLegislatorIdsByIdentifier(database.db, 'bioguide')),
    ).toEqual({ B001299: legislator?.id });
    expect(Object.fromEntries(await loadLegislatorIdsByIdentifier(database.db, 'lis'))).toEqual({
      S436: legislator?.id,
    });
  });

  it('inserts a bill only when absent and never touches an existing one', async () => {
    await seedReferenceData(database.db);
    const sessionId = (await findLegislativeSessionId(database.db, 'federal', '119')) ?? '';
    const row = {
      level: 'federal',
      source: 'congress_gov',
      sourceId: '119-hr-5103',
      sessionId,
      chamber: 'house',
      billType: 'hr',
      number: 5103,
      identifier: 'H.R. 5103',
      slug: 'hr-5103-119',
      title: 'H.R. 5103',
    } as const;
    const first = await insertBillIfAbsent(database.db, row);
    expect(first.created).toBe(true);
    await database.db
      .update(bills)
      .set({ title: 'Hydrated title', detailFetchedAt: new Date(FIXED_NOW) })
      .where(eq(bills.id, first.billId));
    const [before] = await database.db.select().from(bills);
    const second = await insertBillIfAbsent(database.db, row);
    expect(second).toEqual({ billId: first.billId, created: false });
    expect(await database.db.select().from(bills)).toEqual([before]);
  });
});
