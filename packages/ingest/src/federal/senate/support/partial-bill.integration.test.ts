import { bills, legislativeSessions } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { ensureCongressSession, findCongressSessionId } from './congress-session.js';
import { ensurePartialBill } from './partial-bill.js';

describe('insert-if-absent federal rows', () => {
  const testDatabase = useTestDatabase();

  describe('ensurePartialBill', () => {
    let sessionId = '';

    beforeEach(async () => {
      sessionId = await ensureCongressSession(testDatabase.db, 119);
    });

    it('inserts a partial congress_gov row when the bill is absent', async () => {
      const ensured = await ensurePartialBill(testDatabase.db, {
        key: { congress: 119, type: 'hconres', number: 89 },
        sessionId,
        title: 'A concurrent resolution directing the President …',
        officialTitle: 'A concurrent resolution directing the President …',
      });
      expect(ensured.created).toBe(true);
      const [row] = await testDatabase.db.select().from(bills).where(eq(bills.id, ensured.billId));
      expect(row).toMatchObject({
        level: 'federal',
        source: 'congress_gov',
        sourceId: '119-hconres-89',
        sessionId,
        chamber: 'house',
        billType: 'hconres',
        number: 89,
        identifier: 'H.Con.Res. 89',
        slug: 'hconres-89-119',
        title: 'A concurrent resolution directing the President …',
        officialTitle: 'A concurrent resolution directing the President …',
        // M1-04's billWebUrl, so the row matches a House-created partial bill column for column.
        sourceUrl: 'https://www.congress.gov/bill/119th-congress/house-concurrent-resolution/89',
        detailFetchedAt: null,
        introducedOn: null,
        raw: null,
      });
    });

    it('returns the same id without creating on a second call', async () => {
      const input = {
        key: { congress: 119, type: 's', number: 4668 },
        sessionId,
        title: 'S. 4668',
        officialTitle: null,
      } as const;
      const first = await ensurePartialBill(testDatabase.db, input);
      const second = await ensurePartialBill(testDatabase.db, { ...input, title: 'Another title' });
      expect(second).toEqual({ billId: first.billId, created: false });
      const rows = await testDatabase.db.select().from(bills);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.title).toBe('S. 4668');
    });

    it('never modifies a hydrated bill', async () => {
      const [hydrated] = await testDatabase.db
        .insert(bills)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: '119-hr-6500',
          sessionId,
          chamber: 'house',
          billType: 'hr',
          number: 6500,
          identifier: 'H.R. 6500',
          slug: 'hr-6500-119',
          title: 'Continuing Appropriations Act, 2027',
          officialTitle: 'Making continuing appropriations for fiscal year 2027.',
          detailFetchedAt: new Date('2026-09-01T00:00:00Z'),
          introducedOn: '2026-07-01',
          raw: { hydrated: true },
        })
        .returning();
      const before = await testDatabase.db.select().from(bills);
      const ensured = await ensurePartialBill(testDatabase.db, {
        key: { congress: 119, type: 'hr', number: 6500 },
        sessionId,
        title: 'An act making continuing appropriations …',
        officialTitle: null,
      });
      expect(ensured).toEqual({ billId: hydrated?.id, created: false });
      expect(await testDatabase.db.select().from(bills)).toEqual(before);
    });
  });

  describe('ensureCongressSession', () => {
    it('creates the federal session row with the seed values, once', async () => {
      expect(await findCongressSessionId(testDatabase.db, 119)).toBeNull();
      const id = await ensureCongressSession(testDatabase.db, 119);
      expect(await ensureCongressSession(testDatabase.db, 119)).toBe(id);
      const rows = await testDatabase.db.select().from(legislativeSessions);
      expect(rows).toEqual([
        expect.objectContaining({
          id,
          level: 'federal',
          identifier: '119',
          name: '119th Congress',
          classification: 'regular',
          startOn: '2025-01-03',
          endOn: '2027-01-03',
          isActive: false,
        }),
      ]);
    });

    it('never modifies an existing row', async () => {
      await testDatabase.db.insert(legislativeSessions).values({
        level: 'federal',
        identifier: '120',
        name: 'Hand-edited name',
        isActive: true,
      });
      const before = await testDatabase.db.select().from(legislativeSessions);
      await ensureCongressSession(testDatabase.db, 120);
      expect(await testDatabase.db.select().from(legislativeSessions)).toEqual(before);
    });
  });
});
