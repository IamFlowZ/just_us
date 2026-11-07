/**
 * M1-09 A15 (acceptance, tester): summaries stay attached to their bill_versions. A version that
 * vanishes from its bill's set is marked removed, never deleted, so its summary does not cascade away,
 * and it is still the same row when the version reappears.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { bills, billVersions, legislativeSessions } from '../schema/legislation.js';
import { summaries } from '../schema/summaries.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { replaceChildSet } from './replace-child-set.js';
import { upsertBySourceKey } from './upsert-by-source-key.js';

describe('summaries stay attached to bill_versions (A15)', () => {
  const testDatabase = useTestDatabase();

  async function setUp(): Promise<{ readonly billId: string }> {
    const session = singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier: '2026', name: '2026 Regular Session' })
        .returning({ id: legislativeSessions.id }),
      'session',
    );
    const [bill] = await upsertBySourceKey(
      testDatabase.db,
      bills,
      [
        {
          level: 'state',
          source: 'openstates',
          sourceId: 'ocd-bill/summaries',
          sessionId: session.id,
          chamber: 'house',
          billType: 'hb',
          number: 1,
          identifier: 'HB 1',
          slug: 'hb-1-2026',
          title: 'A bill',
        },
      ],
      { managedColumns: [] },
    );
    return { billId: bill?.id ?? '' };
  }

  const replaceVersions = (billId: string, keys: ReadonlyArray<string>) =>
    replaceChildSet(testDatabase.db, {
      table: billVersions,
      parentColumn: billVersions.billId,
      childKeyColumn: billVersions.sourceKey,
      parentId: billId,
      rows: keys.map((key, index) => ({
        billId,
        sourceKey: key,
        sequence: index + 1,
        name: `Version ${key}`,
      })),
      managedColumns: ['sequence', 'name'],
    });

  it('a version dropped from the set keeps its summary; the same version restored is the same row with the summary', async () => {
    const { billId } = await setUp();
    const first = await replaceVersions(billId, ['ih', 'eh']);
    const versionId = first.rows.find((row) => row.childKey === 'eh')?.id ?? '';
    await testDatabase.db.insert(summaries).values({
      billVersionId: versionId,
      generator: 'llm',
      headline: 'What the bill does',
      bodyMarkdown: 'It does a thing.',
      structured: {},
      inputSha256: 'a'.repeat(64),
    });

    await replaceVersions(billId, ['ih']);

    const removed = singleRow(
      await testDatabase.db.select().from(billVersions).where(eq(billVersions.id, versionId)),
      'removed version',
    );
    expect(removed.removedAt).not.toBeNull();
    const summaryWhileRemoved = await testDatabase.db
      .select()
      .from(summaries)
      .where(eq(summaries.billVersionId, versionId));
    expect(summaryWhileRemoved).toHaveLength(1);

    const second = await replaceVersions(billId, ['ih', 'eh']);

    expect(second.rows.find((row) => row.childKey === 'eh')).toMatchObject({
      id: versionId,
      outcome: 'restored',
    });
    const summaryAfterRestore = await testDatabase.db
      .select()
      .from(summaries)
      .where(eq(summaries.billVersionId, versionId));
    expect(summaryAfterRestore).toHaveLength(1);
    expect(summaryAfterRestore[0]?.id).toBe(summaryWhileRemoved[0]?.id);
  });

  it('emptying the set removes no summary either', async () => {
    const { billId } = await setUp();
    const first = await replaceVersions(billId, ['ih']);
    await testDatabase.db.insert(summaries).values({
      billVersionId: first.rows[0]?.id,
      generator: 'crs',
      headline: 'h',
      bodyMarkdown: 'b',
      structured: {},
      inputSha256: 'b'.repeat(64),
    });

    await replaceVersions(billId, []);

    expect(await testDatabase.db.select().from(summaries)).toHaveLength(1);
    expect(await testDatabase.db.select().from(billVersions)).toHaveLength(1);
  });
});
