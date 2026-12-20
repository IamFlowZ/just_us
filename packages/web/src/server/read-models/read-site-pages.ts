/**
 * The whole site's page data from one snapshot: the three reads in one `repeatable read, read only`
 * transaction, so every link a page makes resolves to a page the same build emits (link closure).
 */
import {
  type DatabaseExecutor,
  TransactionRollbackFailedError,
  withTransaction,
} from '@just-us/db';
import { isJustUsError } from '@just-us/shared';
import { WebSiteReadFailedError } from '../errors.js';
import type { BillPageView } from './bill-page-view.js';
import { assertLegislatorPageLimits, type LegislatorPageLimits } from './legislator-page-limits.js';
import type { LegislatorPageView } from './legislator-page-view.js';
import { ALL_PAGES } from './page-selection.js';
import { readBillPages } from './read-bill-pages.js';
import { readLegislatorPages } from './read-legislator-pages.js';
import { readVotePages } from './read-vote-pages.js';
import type { VotePageView } from './vote-page-view.js';

export interface SitePages {
  readonly legislators: readonly LegislatorPageView[];
  readonly bills: readonly BillPageView[];
  readonly votes: readonly VotePageView[];
}

/**
 * The three reads in one `repeatable read, read only` transaction. Call it with a root database, not
 * inside a transaction: a savepoint cannot set the isolation, so withTransaction refuses it
 * (DB_INVALID_LOADER_ARGUMENT).
 * 12 selects plus begin and commit, whatever the data size. A read-only transaction at repeatable
 * read never fails to serialise. Throws the read model's own typed errors as they are, and anything
 * else (database, connection) as WebSiteReadFailedError with the error raised inside the transaction
 * as its cause.
 */
export async function readSitePages(
  database: DatabaseExecutor,
  limits: LegislatorPageLimits,
): Promise<SitePages> {
  assertLegislatorPageLimits(limits);
  try {
    return await withTransaction(
      database,
      async (snapshot) => {
        const legislators = await readLegislatorPages(snapshot, limits, ALL_PAGES);
        const bills = await readBillPages(snapshot, ALL_PAGES);
        const votes = await readVotePages(snapshot, ALL_PAGES);
        return Object.freeze({ legislators, bills, votes });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  } catch (error) {
    // withTransaction keeps the error raised inside the transaction: as is when the rollback worked,
    // or as the cause of TransactionRollbackFailedError when the rollback failed too.
    const rollbackFailed = error instanceof TransactionRollbackFailedError;
    const original = rollbackFailed ? error.cause : error;
    // The read model's own typed errors (WEB_STORED_DATA_INVALID, …) already say what is wrong.
    if (isJustUsError(original)) {
      throw original;
    }
    throw new WebSiteReadFailedError(original, rollbackFailed ? error.rollbackError : undefined);
  }
}
