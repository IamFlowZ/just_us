/**
 * Folds every rolled access-log file into `page_views_daily` and deletes it (M2-25 §4.1). Call it while
 * holding {@link PAGE_VIEW_FOLD_ADVISORY_LOCK_KEY}. A file that cannot be read stays where it is and the
 * others continue; a database failure stops the run.
 */
import type { Clock, Logger } from '@just-us/shared';
import { AccessLogFormatError, describeErrorForRun } from '../common/errors.js';
import type { IngestRunStore } from '../common/ingest-run-store.js';
import { throwIfRunLockLost } from '../common/run-lock-signal.js';
import { aggregatePageViews, type FileAggregate, isReadableLog } from './aggregate-page-views.js';
import { toUtcDay } from './page-view-key.js';
import type { PageViewStore } from './page-view-store.js';
import type { OwnHosts } from './referrer-host.js';
import type { RolledLogDirectory } from './rolled-log-directory.js';

/** The fold's run lock (0x4a55 = 'JU', then the card number). */
export const PAGE_VIEW_FOLD_ADVISORY_LOCK_KEY = 0x4a55_0225;

const PAGE_VIEWS_SCOPE_PREFIX = 'page_views:';
const MILLISECONDS_PER_DAY = 86_400_000;

/** What one run did. */
export interface FoldPageViewsReport {
  readonly filesFolded: number;
  readonly filesAlreadyFolded: number;
  readonly filesFailed: number;
  /** Lines of the folded files. */
  readonly lines: number;
  /** Unreadable lines of the folded files. */
  readonly malformedLines: number;
  readonly rowsWritten: number;
}

/** What {@link foldPageViews} works with. */
export interface FoldPageViewsDependencies {
  readonly directory: RolledLogDirectory;
  readonly store: PageViewStore;
  readonly runs: IngestRunStore;
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
  /** This site's hosts: their referrers are internal clicks and are stored as none. */
  readonly ownHosts: OwnHosts;
  /** Aborts when the connection holding the run lock dies; checked before each file. */
  readonly lockLost?: AbortSignal | undefined;
}

/** The UTC day before `now`: the day the scheduled run completes. */
export function pageViewsScope(now: Date): `page_views:${string}` {
  return `${PAGE_VIEWS_SCOPE_PREFIX}${toUtcDay(new Date(now.getTime() - MILLISECONDS_PER_DAY))}`;
}

interface FoldTotals extends FoldPageViewsReport {
  readonly notCounted: number;
  readonly firstFailure: string | null;
}

const NO_FILES: FoldTotals = {
  filesFolded: 0,
  filesAlreadyFolded: 0,
  filesFailed: 0,
  lines: 0,
  malformedLines: 0,
  rowsWritten: 0,
  notCounted: 0,
  firstFailure: null,
};

/** A Node file-system error (ENOENT, EACCES, EIO, …); anything else is not the file's fault. */
function isFileSystemError(error: unknown): boolean {
  return error instanceof Error && 'syscall' in error && 'code' in error;
}

async function readAggregate(
  directory: RolledLogDirectory,
  fileName: string,
  ownHosts: OwnHosts,
): Promise<FileAggregate> {
  const aggregate = await aggregatePageViews(directory.readLines(fileName), ownHosts);
  if (!isReadableLog(aggregate)) {
    throw new AccessLogFormatError({
      fileName,
      lineCount: aggregate.lineCount,
      malformedCount: aggregate.malformedCount,
    });
  }
  return aggregate;
}

function withFailure(totals: FoldTotals, error: unknown): FoldTotals {
  return {
    ...totals,
    filesFailed: totals.filesFailed + 1,
    firstFailure: totals.firstFailure ?? describeErrorForRun(error),
  };
}

async function foldOneFile(
  dependencies: FoldPageViewsDependencies,
  totals: FoldTotals,
  fileName: string,
): Promise<FoldTotals> {
  const { directory, store, clock, logger, ownHosts } = dependencies;
  let aggregate: FileAggregate;
  try {
    aggregate = await readAggregate(directory, fileName, ownHosts);
  } catch (error) {
    if (!(error instanceof AccessLogFormatError) && !isFileSystemError(error)) {
      throw error;
    }
    logger.error({ err: error, fileName }, 'Access-log file could not be read; it is kept');
    return withFailure(totals, error);
  }
  if (aggregate.malformedCount > 0) {
    // The number only: an unreadable line is text nobody has checked.
    logger.warn(
      { fileName, malformedLines: aggregate.malformedCount },
      'Access-log file has unreadable lines',
    );
  }
  const outcome = await store.foldFile({
    fileName,
    lineCount: aggregate.lineCount,
    counts: aggregate.counts,
    foldedAt: new Date(clock.now()),
  });
  const folded: FoldTotals =
    outcome.kind === 'already-folded'
      ? { ...totals, filesAlreadyFolded: totals.filesAlreadyFolded + 1 }
      : {
          ...totals,
          filesFolded: totals.filesFolded + 1,
          lines: totals.lines + aggregate.lineCount,
          malformedLines: totals.malformedLines + aggregate.malformedCount,
          notCounted: totals.notCounted + aggregate.notCounted,
          rowsWritten: totals.rowsWritten + outcome.rowsWritten,
        };
  try {
    await directory.deleteFile(fileName);
  } catch (error) {
    if (!isFileSystemError(error)) {
      throw error;
    }
    // The ledger has the file, so the next run deletes it without counting it again.
    logger.error({ err: error, fileName }, 'Folded access-log file could not be deleted');
    return withFailure(folded, error);
  }
  return folded;
}

function countsOf(totals: FoldTotals) {
  return {
    fetched: totals.lines,
    inserted: totals.rowsWritten,
    skipped: totals.malformedLines + totals.notCounted,
    failed: totals.filesFailed,
  };
}

/**
 * Runs the fold under one `ingest_runs` row (`access_log`, `page_views:<yesterday UTC>`). Resolves with
 * the report also when files failed (`filesFailed > 0`, run `failed`).
 * @throws whatever stopped the run (database, directory listing, lost lock); its run row is `failed`.
 */
export async function foldPageViews(
  dependencies: FoldPageViewsDependencies,
): Promise<FoldPageViewsReport> {
  const { directory, runs, clock, logger, lockLost } = dependencies;
  await runs.abandonStaleRuns('access_log', { scopePrefix: PAGE_VIEWS_SCOPE_PREFIX });
  const runId = await runs.start({
    source: 'access_log',
    scope: pageViewsScope(new Date(clock.now())),
    since: undefined,
  });
  let totals = NO_FILES;
  try {
    for (const fileName of await directory.listFiles()) {
      throwIfRunLockLost(lockLost);
      totals = await foldOneFile(dependencies, totals, fileName);
    }
  } catch (error) {
    try {
      await runs.finish(runId, {
        status: 'failed',
        counts: countsOf(totals),
        watermark: null,
        error: describeErrorForRun(error),
      });
    } catch (finishError) {
      // The database is probably gone; the next run closes this row as abandoned. Report the cause.
      logger.error({ err: finishError }, 'Could not close the page-view fold run');
    }
    throw error;
  }
  await runs.finish(runId, {
    status: totals.filesFailed === 0 ? 'succeeded' : 'failed',
    counts: countsOf(totals),
    watermark: null,
    error:
      totals.firstFailure === null
        ? null
        : `${totals.filesFailed} file(s) failed; first: ${totals.firstFailure}`,
  });
  const { notCounted: _notCounted, firstFailure: _firstFailure, ...report } = totals;
  return report;
}
