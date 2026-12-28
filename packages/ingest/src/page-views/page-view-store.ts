/**
 * Writes one file's counts (M2-25 §3.4). The upsert ADDS, because one day can span files (a roll by
 * size, or a day's last lines in the next file). That is safe only because the ledger claim commits in
 * the same transaction: a file is counted once or not at all.
 */
import {
  chunkArray,
  computeMaxRowsPerStatement,
  type Database,
  pageViewLogFiles,
  pageViewsDaily,
  withTransaction,
} from '@just-us/db';
import { getTableColumns, sql } from 'drizzle-orm';
import type { PageViewCount } from './aggregate-page-views.js';

/** What `foldFile` did. */
export type FoldFileOutcome =
  | { readonly kind: 'folded'; readonly rowsWritten: number }
  | { readonly kind: 'already-folded' };

/** The fold's writes. */
export interface PageViewStore {
  /** One transaction: claims file_name in the ledger, then adds the counts. A claimed name writes nothing. */
  readonly foldFile: (input: {
    readonly fileName: string;
    readonly lineCount: number;
    readonly counts: readonly PageViewCount[];
    readonly foldedAt: Date;
  }) => Promise<FoldFileOutcome>;
}

const ROWS_PER_STATEMENT = computeMaxRowsPerStatement(
  Object.keys(getTableColumns(pageViewsDaily)).length,
);

/** The database store. */
export function createPageViewStore(db: Database): PageViewStore {
  return Object.freeze<PageViewStore>({
    foldFile: ({ fileName, lineCount, counts, foldedAt }) =>
      withTransaction(db, async (transaction): Promise<FoldFileOutcome> => {
        const claimed = await transaction
          .insert(pageViewLogFiles)
          .values({ fileName, lineCount, foldedAt })
          .onConflictDoNothing({ target: pageViewLogFiles.fileName })
          .returning({ fileName: pageViewLogFiles.fileName });
        if (claimed.length === 0) {
          return { kind: 'already-folded' };
        }
        for (const chunk of chunkArray(counts, ROWS_PER_STATEMENT)) {
          await transaction
            .insert(pageViewsDaily)
            .values([...chunk])
            .onConflictDoUpdate({
              target: [
                pageViewsDaily.day,
                pageViewsDaily.pageType,
                pageViewsDaily.pagePath,
                pageViewsDaily.statusClass,
                pageViewsDaily.referrerHost,
              ],
              set: { viewCount: sql`${pageViewsDaily.viewCount} + excluded.view_count` },
            });
        }
        return { kind: 'folded', rowsWritten: counts.length };
      }),
  });
}
