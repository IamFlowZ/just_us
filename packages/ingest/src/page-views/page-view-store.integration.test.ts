/** The ledger and the counts commit together (M2-25 AC 2b). */
import { pageViewLogFiles, pageViewsDaily } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import type { PageViewCount } from './aggregate-page-views.js';
import { createPageViewStore } from './page-view-store.js';

const database = useIsolatedTestDatabase();
const FOLDED_AT = new Date('2026-12-29T00:20:00.000Z');
const MIDNIGHT_FILE = 'access-2026-12-29T00-00-00.002-time.log';
const SIZE_FILE = 'access-2026-12-28T14-24-09.953-size.log';

const count = (overrides: Partial<PageViewCount> = {}): PageViewCount => ({
  day: '2026-12-28',
  pageType: 'lookup',
  pagePath: '/lookup',
  statusClass: '2xx',
  referrerHost: '',
  viewCount: 3,
  ...overrides,
});
const fold = (fileName: string, counts: readonly PageViewCount[]) =>
  createPageViewStore(database.db).foldFile({
    fileName,
    lineCount: 10,
    counts,
    foldedAt: FOLDED_AT,
  });

describe('createPageViewStore.foldFile', () => {
  it('writes the counts and the ledger row', async () => {
    const counts = [count(), count({ referrerHost: 'www.google.com', viewCount: 1 })];
    expect(await fold(MIDNIGHT_FILE, counts)).toEqual({ kind: 'folded', rowsWritten: 2 });
    expect(await database.db.select().from(pageViewsDaily)).toEqual(counts);
    expect(await database.db.select().from(pageViewLogFiles)).toEqual([
      { fileName: MIDNIGHT_FILE, lineCount: 10, foldedAt: FOLDED_AT },
    ]);
  });

  it('the same file twice changes nothing the second time', async () => {
    await fold(MIDNIGHT_FILE, [count()]);
    expect(await fold(MIDNIGHT_FILE, [count()])).toEqual({ kind: 'already-folded' });
    expect(await database.db.select().from(pageViewsDaily)).toEqual([count()]);
  });

  it('two files of one day add up', async () => {
    await fold(SIZE_FILE, [count({ viewCount: 5 })]);
    await fold(MIDNIGHT_FILE, [count({ viewCount: 2 })]);
    expect(await database.db.select().from(pageViewsDaily)).toEqual([count({ viewCount: 7 })]);
  });

  it('two concurrent folds of one file count it once', async () => {
    const outcomes = await Promise.all([
      fold(MIDNIGHT_FILE, [count()]),
      fold(MIDNIGHT_FILE, [count()]),
    ]);
    expect(outcomes.map((outcome) => outcome.kind).toSorted()).toEqual([
      'already-folded',
      'folded',
    ]);
    expect(await database.db.select().from(pageViewsDaily)).toEqual([count()]);
  });

  it('a failure after the ledger insert rolls both back, so the file can be folded again', async () => {
    // The table's own check refuses the path: the last guard against visitor text.
    await expect(
      fold(MIDNIGHT_FILE, [count(), count({ pagePath: '/1 Nonexistent Fixture Way' })]),
    ).rejects.toThrow();
    expect(await database.db.select().from(pageViewLogFiles)).toEqual([]);
    expect(await database.db.select().from(pageViewsDaily)).toEqual([]);
    expect(await fold(MIDNIGHT_FILE, [count()])).toMatchObject({ kind: 'folded' });
  });

  it('an empty file is still recorded, and more rows than one statement holds are all written', async () => {
    expect(await fold(SIZE_FILE, [])).toEqual({ kind: 'folded', rowsWritten: 0 });
    const many = Array.from({ length: 2_500 }, (_, index) =>
      count({ pageType: 'bill', pagePath: `/bills/us/119/hr/${index}` }),
    );
    await fold(MIDNIGHT_FILE, many);
    expect(await database.db.$count(pageViewsDaily)).toBe(2_500);
    expect(await database.db.$count(pageViewLogFiles)).toBe(2);
  });
});
