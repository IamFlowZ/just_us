/**
 * M2-17 §4.1: `ingest indiana-term-history` orchestration. List the two openstates/people
 * directories at a pinned commit, read our Open States legislators and their live terms, fetch every
 * held person's file (all fetches precede all writes), parse, map and plan (pure), then write one
 * transaction per legislator. A dry run plans the same and writes nothing. No Open States API
 * request is made.
 */
import type { DatabaseExecutor, DatabaseHandle } from '@just-us/db';
import type { Logger } from '@just-us/shared';
import { withTryAdvisoryLock } from '../../common/advisory-lock.js';
import { describeErrorForRun } from '../../common/errors.js';
import type { IngestRunStore } from '../../common/ingest-run-store.js';
import { throwIfRunLockLost } from '../../common/run-lock-signal.js';
import type { PeopleRepoClient } from '../client/people-repo-client.js';
import {
  INDIANA_PEOPLE_DIRECTORIES,
  type IndianaPeopleDirectory,
  type PeopleRepoFileRef,
  type PeopleRepoListingEntry,
} from '../client/people-repo-dtos.js';
import { INDIANA_INGEST_SCOPES } from '../constants.js';
import { loadPersonTermHistory, type PersonTermHistoryWrite } from '../load/load-term-history.js';
import { readTermHistorySubjects } from '../load/read-term-history-subjects.js';
import { mapPublishedRoles } from '../map/map-published-roles.js';
import { parsePersonFile } from '../map/parse-person-file.js';
import {
  type PersonTermPlan,
  planPersonTermHistory,
  type TermHistorySubject,
} from '../map/plan-term-history.js';
import { INDIANA_RUN_SOURCE } from './ingest-context.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY, INDIANA_SCOPE_FAMILY } from './run-indiana-ingest.js';
import {
  changeLinesOf,
  conflictLinesOf,
  countPlannedTerms,
  type IndianaTermHistoryReport,
  type IndianaTermHistoryRunCounts,
  TERM_HISTORY_FAILURE_KINDS,
  type TermHistoryFailureKind,
} from './term-history-report.js';

/** What the term-history run needs from the outside world. */
export interface TermHistoryDependencies {
  readonly db: DatabaseExecutor;
  readonly peopleRepo: PeopleRepoClient;
  readonly logger: Logger;
  /** createDryRunIngestRunStore on a dry run. */
  readonly runStore: IngestRunStore;
}

/** Options of one run. */
export interface TermHistoryOptions {
  /** A full 40-hex commit of openstates/people. */
  readonly commit: string;
  readonly dryRun: boolean;
  readonly signal?: AbortSignal | undefined;
  /**
   * M1-16: the Indiana run lock's signal (set by runLockedIndianaTermHistory). Checked before every
   * file fetch and every legislator's write transaction: once it aborts, the run row is finished
   * `failed` with INGEST_RUN_LOCK_LOST and the counts reached so far, and the error propagates.
   */
  readonly lockLost?: AbortSignal | undefined;
}

/** Log messages of the run (one warn line per item, never a YAML body). */
export const TERM_HISTORY_LOG_MESSAGES = {
  unrecognisedFile: 'openstates/people file name carries no person id; skipped',
  duplicateFile: 'openstates/people lists one person in several files; skipped',
  unknownCurrentPerson:
    'openstates/people lists a current Indiana legislator we do not hold (roster drift between the API and the YAML)',
  missingActiveLegislator: 'Active Indiana legislator has no openstates/people file at the commit',
  fileUnusable: 'openstates/people file could not be used; skipped',
  personConflict: 'Indiana term history not written for a legislator: published roles conflict',
  finished: 'Indiana term history backfill finished',
  abandoned: 'marked runs left running by a killed process as failed',
} as const;

const LEGISLATURE_DIRECTORY: IndianaPeopleDirectory = 'data/in/legislature';
const NO_WRITES: PersonTermHistoryWrite = { removed: 0, inserted: 0, updated: 0, restored: 0 };

/** Mutable progress of one run; local to the run, never shared. */
interface TermHistoryTally {
  readonly failureKinds: TermHistoryFailureKind[];
  filesListed: number;
  filesListedByDirectory: Record<IndianaPeopleDirectory, number>;
  fetched: number;
  skipped: number;
  legislatorsMissingFromSource: number;
  legislatorsWithoutTerms: string[];
  plans: readonly PersonTermPlan[];
  writes: PersonTermHistoryWrite;
}

function createTally(): TermHistoryTally {
  return {
    failureKinds: [],
    filesListed: 0,
    filesListedByDirectory: { 'data/in/legislature': 0, 'data/in/retired': 0 },
    fetched: 0,
    skipped: 0,
    legislatorsMissingFromSource: 0,
    legislatorsWithoutTerms: [],
    plans: [],
    writes: NO_WRITES,
  };
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** `{ kind: n }` for the kinds present, keys sorted; undefined when nothing failed. */
function failedByKindOf(
  kinds: readonly TermHistoryFailureKind[],
): IndianaTermHistoryRunCounts['failedByKind'] {
  if (kinds.length === 0) {
    return undefined;
  }
  return Object.fromEntries(
    TERM_HISTORY_FAILURE_KINDS.toSorted(compareCodeUnits)
      .map((kind) => [kind, kinds.filter((candidate) => candidate === kind).length] as const)
      .filter(([, count]) => count > 0),
  );
}

function countsOf(tally: TermHistoryTally, commit: string): IndianaTermHistoryRunCounts {
  const failedByKind = failedByKindOf(tally.failureKinds);
  return {
    fetched: tally.fetched,
    inserted: tally.writes.inserted,
    updated: tally.writes.updated,
    restored: tally.writes.restored,
    removed: tally.writes.removed,
    skipped: tally.skipped,
    failed: tally.failureKinds.length,
    ...(failedByKind === undefined ? {} : { failedByKind }),
    filesListed: tally.filesListed,
    ...countPlannedTerms(tally.plans),
    legislatorsWithoutTerms: tally.legislatorsWithoutTerms.length,
    legislatorsMissingFromSource: tally.legislatorsMissingFromSource,
    sourceCommit: commit,
  };
}

function addWrites(
  total: PersonTermHistoryWrite,
  write: PersonTermHistoryWrite,
): PersonTermHistoryWrite {
  return {
    removed: total.removed + write.removed,
    inserted: total.inserted + write.inserted,
    updated: total.updated + write.updated,
    restored: total.restored + write.restored,
  };
}

/**
 * The listing → each held legislator's file, tallying and warning as it goes. Unrecognised names and
 * duplicated people are failures; people we do not hold are skipped; held legislators without a file
 * are counted. Returns the files to fetch in subject (slug) order.
 */
function partitionListing(
  dependencies: TermHistoryDependencies,
  tally: TermHistoryTally,
  entries: readonly PeopleRepoListingEntry[],
  subjects: readonly TermHistorySubject[],
): readonly { readonly subject: TermHistorySubject; readonly ref: PeopleRepoFileRef }[] {
  const { logger } = dependencies;
  const refsByPersonId = new Map<string, PeopleRepoFileRef[]>();
  for (const entry of entries) {
    if (entry.kind === 'unrecognised') {
      tally.failureKinds.push('unrecognised-file-name');
      logger.warn(
        { directory: entry.directory, fileName: entry.name },
        TERM_HISTORY_LOG_MESSAGES.unrecognisedFile,
      );
      continue;
    }
    const personId = entry.ref.personIdFromFileName;
    refsByPersonId.set(personId, [...(refsByPersonId.get(personId) ?? []), entry.ref]);
  }
  const subjectsByPersonId = new Map(subjects.map((subject) => [subject.personId, subject]));
  for (const [personId, refs] of refsByPersonId) {
    if (refs.length > 1) {
      tally.failureKinds.push('duplicate-person-file');
      logger.warn(
        { personId, files: refs.map((ref) => `${ref.directory}/${ref.fileName}`) },
        TERM_HISTORY_LOG_MESSAGES.duplicateFile,
      );
      continue;
    }
    if (!subjectsByPersonId.has(personId)) {
      tally.skipped += refs.length;
      const [ref] = refs;
      if (ref?.directory === LEGISLATURE_DIRECTORY) {
        logger.warn(
          { personId, fileName: ref.fileName },
          TERM_HISTORY_LOG_MESSAGES.unknownCurrentPerson,
        );
      }
    }
  }
  return subjects.flatMap((subject) => {
    const refs = refsByPersonId.get(subject.personId) ?? [];
    const [ref, ...others] = refs;
    if (ref === undefined) {
      tally.legislatorsMissingFromSource += 1;
      if (subject.isActive) {
        logger.warn(
          { slug: subject.slug, personId: subject.personId },
          TERM_HISTORY_LOG_MESSAGES.missingActiveLegislator,
        );
      }
      return [];
    }
    // A duplicated person was already counted failed above.
    return others.length === 0 ? [{ subject, ref }] : [];
  });
}

async function fetchAndPlan(
  dependencies: TermHistoryDependencies,
  tally: TermHistoryTally,
  files: readonly { readonly subject: TermHistorySubject; readonly ref: PeopleRepoFileRef }[],
  signal: AbortSignal | undefined,
  lockLost: AbortSignal | undefined,
): Promise<readonly PersonTermPlan[]> {
  const fetched: {
    readonly subject: TermHistorySubject;
    readonly ref: PeopleRepoFileRef;
    readonly text: string;
  }[] = [];
  // One at a time; the raw host's policy paces them. Every fetch finishes before any write.
  for (const file of files) {
    throwIfRunLockLost(lockLost);
    fetched.push({ ...file, text: await dependencies.peopleRepo.fetchFile(file.ref, signal) });
    tally.fetched += 1;
  }
  return fetched.flatMap(({ subject, ref, text }): PersonTermPlan[] => {
    const parsed = parsePersonFile(ref, text);
    if (parsed.kind === 'issue') {
      tally.failureKinds.push(parsed.issue);
      dependencies.logger.warn(
        { fileName: parsed.fileName, issue: parsed.issue, detail: parsed.detail },
        TERM_HISTORY_LOG_MESSAGES.fileUnusable,
      );
      return [];
    }
    if (subject.terms.length === 0) {
      tally.legislatorsWithoutTerms.push(subject.slug);
      return [];
    }
    const plan = planPersonTermHistory(subject, mapPublishedRoles(parsed.person));
    if (plan.kind === 'conflict') {
      tally.failureKinds.push('person-conflict');
      dependencies.logger.warn(
        { slug: subject.slug, conflict: plan.conflict, detail: plan.detail },
        TERM_HISTORY_LOG_MESSAGES.personConflict,
      );
    }
    return [plan];
  });
}

function reportOf(
  tally: TermHistoryTally,
  options: TermHistoryOptions,
  runId: string | null,
): IndianaTermHistoryReport {
  return {
    dryRun: options.dryRun,
    commit: options.commit,
    runId,
    counts: countsOf(tally, options.commit),
    filesListedByDirectory: { ...tally.filesListedByDirectory },
    changes: changeLinesOf(tally.plans),
    conflicts: conflictLinesOf(tally.plans),
    legislatorsWithoutTerms: tally.legislatorsWithoutTerms.toSorted(compareCodeUnits),
  };
}

/**
 * The unlocked body (the command wraps a real run in the Indiana run lock). Opens an
 * `indiana:term-history` run row, finishes it succeeded with the counts (and `sourceCommit`), or
 * failed with the error, which then propagates. Nothing is written before every file is fetched.
 */
export async function runIndianaTermHistory(
  dependencies: TermHistoryDependencies,
  options: TermHistoryOptions,
): Promise<IndianaTermHistoryReport> {
  const { db, peopleRepo, runStore, logger } = dependencies;
  const startedRunId = await runStore.start({
    source: INDIANA_RUN_SOURCE,
    scope: INDIANA_INGEST_SCOPES.termHistory,
    since: undefined,
  });
  const runId = options.dryRun ? null : startedRunId;
  const tally = createTally();
  try {
    const entries: PeopleRepoListingEntry[] = [];
    for (const directory of INDIANA_PEOPLE_DIRECTORIES) {
      const listed = await peopleRepo.listDirectory(options.commit, directory, options.signal);
      tally.filesListedByDirectory[directory] = listed.length;
      tally.filesListed += listed.length;
      entries.push(...listed);
    }
    const subjects = await readTermHistorySubjects(db);
    const files = partitionListing(dependencies, tally, entries, subjects);
    tally.plans = await fetchAndPlan(dependencies, tally, files, options.signal, options.lockLost);
    if (!options.dryRun) {
      for (const plan of tally.plans) {
        if (plan.kind === 'planned' && plan.terms.some((term) => term.write !== 'none')) {
          throwIfRunLockLost(options.lockLost);
          tally.writes = addWrites(tally.writes, await loadPersonTermHistory(db, plan));
        }
      }
    }
    // M1-16: a lock lost during the last write fails the row instead of finishing it succeeded.
    throwIfRunLockLost(options.lockLost);
    const report = reportOf(tally, options, runId);
    await runStore.finish(startedRunId, {
      status: 'succeeded',
      counts: report.counts,
      watermark: null,
      error: null,
    });
    logger.info(
      { dryRun: options.dryRun, commit: options.commit, counts: report.counts },
      TERM_HISTORY_LOG_MESSAGES.finished,
    );
    return report;
  } catch (error) {
    await runStore.finish(startedRunId, {
      status: 'failed',
      counts: countsOf(tally, options.commit),
      watermark: null,
      error: describeErrorForRun(error),
    });
    throw error;
  }
}

/**
 * A real run under the Indiana run lock (M1-13, the lock `ingest indiana` and
 * `repair-latest-actions` take): a held lock throws IngestAlreadyRunningError before any request or
 * write. Once held, every `running` Indiana row is stale and is marked abandoned. A dry run takes no
 * lock and writes nothing. The lock's lost-connection signal becomes `options.lockLost` (M1-16).
 */
export async function runLockedIndianaTermHistory(
  pool: DatabaseHandle['pool'],
  dependencies: TermHistoryDependencies,
  options: TermHistoryOptions,
): Promise<IndianaTermHistoryReport> {
  if (options.dryRun) {
    return runIndianaTermHistory(dependencies, options);
  }
  return withTryAdvisoryLock(
    pool,
    INDIANA_INGEST_ADVISORY_LOCK_KEY,
    async (lockLost) => {
      const abandoned = await dependencies.runStore.abandonStaleRuns(INDIANA_RUN_SOURCE, {
        scopePrefix: INDIANA_SCOPE_FAMILY,
      });
      if (abandoned > 0) {
        dependencies.logger.warn({ abandoned }, TERM_HISTORY_LOG_MESSAGES.abandoned);
      }
      return runIndianaTermHistory(dependencies, { ...options, lockLost });
    },
    { logger: dependencies.logger },
  );
}
