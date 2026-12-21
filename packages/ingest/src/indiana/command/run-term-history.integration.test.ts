/**
 * M2-17 end to end against the test database: the recorded openstates/people fixtures (replayed by
 * URL; nothing touches the network) over the eight fixture people seeded as dev holds them.
 */
import { ingestRuns, seedAll, terms } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import type { FetchFunction } from '@just-us/shared';
import { replayFetch } from '@just-us/shared';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { withTryAdvisoryLock } from '../../common/advisory-lock.js';
import { IngestAlreadyRunningError } from '../../common/errors.js';
import {
  ABANDONED_RUN_ERROR,
  createDryRunIngestRunStore,
  createIngestRunStore,
} from '../../common/ingest-run-store.js';
import { createCapturingLogger } from '../../federal/senate/testing/database-fixtures.js';
import type { PeopleRepoClient } from '../client/people-repo-client.js';
import { OpenStatesPeopleRepoUnavailableError } from '../errors.js';
import { SILENT_LOGGER } from '../test-support/ingest-harness.js';
import {
  createReplayingPeopleRepo,
  fixtureFileRef,
  PEOPLE_REPO_FIXTURE_COMMIT,
  PEOPLE_REPO_FIXTURES_DIRECTORY,
} from '../test-support/people-repo-fixtures.js';
import {
  type SeededTermHistory,
  seedTermHistoryPeople,
} from '../test-support/term-history-seed.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from './run-indiana-ingest.js';
import { runLockedIndianaTermHistory, TERM_HISTORY_LOG_MESSAGES } from './run-term-history.js';

const NOW = Date.parse('2026-12-21T15:00:00.000Z');
const COMMIT = PEOPLE_REPO_FIXTURE_COMMIT;

describe('ingest indiana-term-history (M2-17)', () => {
  const database = useTestDatabase();
  let seeded: SeededTermHistory;

  beforeEach(async () => {
    await seedAll(database.db);
    seeded = await seedTermHistoryPeople(database.db);
  });

  function run(
    options: {
      readonly dryRun?: boolean;
      readonly peopleRepo?: PeopleRepoClient;
      readonly logger?: ReturnType<typeof createCapturingLogger>['logger'];
    } = {},
  ) {
    const dryRun = options.dryRun ?? false;
    const clock = { now: () => NOW };
    return runLockedIndianaTermHistory(
      database.pool,
      {
        db: database.db,
        peopleRepo: options.peopleRepo ?? createReplayingPeopleRepo(),
        logger: options.logger ?? SILENT_LOGGER,
        runStore: dryRun
          ? createDryRunIngestRunStore(database.db)
          : createIngestRunStore(database.db, clock),
      },
      { commit: COMMIT, dryRun },
    );
  }

  /** Every Indiana term, live or removed, keyed for comparison. */
  async function termRows() {
    return database.db
      .select({
        id: terms.id,
        legislatorId: terms.legislatorId,
        startOn: terms.startOn,
        endOn: terms.endOn,
        startSource: terms.startSource,
        endSource: terms.endSource,
        removedAt: terms.removedAt,
        updatedAt: terms.updatedAt,
      })
      .from(terms)
      .orderBy(asc(terms.id));
  }

  function termIdOf(key: string): string {
    const id = seeded.termIdByKey.get(key);
    if (id === undefined) {
      throw new Error(`no seeded term ${key}`);
    }
    return id;
  }

  async function termById(id: string) {
    const [row] = (await termRows()).filter((candidate) => candidate.id === id);
    return row;
  }

  async function liveTermsOf(slug: Parameters<SeededTermHistory['legislatorIdBySlug']['get']>[0]) {
    const legislatorId = seeded.legislatorIdBySlug.get(slug);
    return (await termRows())
      .filter((row) => row.legislatorId === legislatorId && row.removedAt === null)
      .map(({ startOn, endOn, startSource, endSource }) => ({
        startOn,
        endOn,
        startSource,
        endSource,
      }));
  }

  it('re-dates, confirms and keeps terms as designed, and records one succeeded run with sourceCommit', async () => {
    const report = await run();

    // Genda: the derived row is removed, a live published row starts 2022-11-09.
    expect(await termById(termIdOf('mark-genda IN-HD-41 2025-11-18'))).toMatchObject({
      startOn: '2025-11-18',
      startSource: 'derived',
      removedAt: expect.any(Date),
    });
    expect(await liveTermsOf('mark-genda')).toEqual([
      { startOn: '2022-11-09', endOn: null, startSource: 'published', endSource: 'derived' },
    ]);
    // Davis: the senate term is confirmed in place (same id); the house term is untouched.
    expect(await termById(termIdOf('michelle-davis IN-SD-41 2026-11-04'))).toMatchObject({
      startOn: '2026-11-04',
      startSource: 'published',
      endSource: 'derived',
      removedAt: null,
    });
    expect(await termById(termIdOf('michelle-davis IN-HD-58 2025-11-18'))).toMatchObject({
      startSource: 'derived',
      endSource: 'derived',
      endOn: '2026-11-03',
      removedAt: null,
    });
    // Walker: start unpublished, end kept. McKinley: re-dated later, end kept.
    expect(await liveTermsOf('greg-walker')).toEqual([
      { startOn: '2025-11-18', endOn: '2026-11-03', startSource: 'derived', endSource: 'derived' },
    ]);
    expect(await liveTermsOf('nick-mckinley')).toEqual([
      {
        startOn: '2026-02-09',
        endOn: '2026-11-03',
        startSource: 'published',
        endSource: 'derived',
      },
    ]);
    expect(await liveTermsOf('mike-young')).toEqual([
      { startOn: '2022-07-28', endOn: null, startSource: 'published', endSource: 'derived' },
    ]);
    expect(await liveTermsOf('craig-snow')).toEqual([
      { startOn: '2022-11-09', endOn: null, startSource: 'published', endSource: 'derived' },
    ]);
    // Zay has a file but no terms: nothing is inserted.
    expect(await liveTermsOf('andy-zay')).toEqual([]);

    const expectedCounts = {
      fetched: 8,
      inserted: 4,
      updated: 2,
      unchanged: 2,
      restored: 0,
      removed: 4,
      skipped: 2,
      failed: 0,
      filesListed: 10,
      startsConfirmed: 2,
      startsRedated: 4,
      startsUnpublished: 1,
      endsPublished: 0,
      endsLaterThanObserved: 2,
      termsWithoutPublishedRole: 1,
      termsAmbiguous: 0,
      legislatorsWithoutTerms: 1,
      legislatorsMissingFromSource: 0,
      sourceCommit: COMMIT,
    };
    expect(report.counts).toEqual(expectedCounts);
    expect(report.legislatorsWithoutTerms).toEqual(['andy-zay']);
    const runs = await database.db
      .select({
        id: ingestRuns.id,
        source: ingestRuns.source,
        scope: ingestRuns.scope,
        status: ingestRuns.status,
        counts: ingestRuns.counts,
        watermark: ingestRuns.watermark,
        error: ingestRuns.error,
      })
      .from(ingestRuns);
    expect(runs).toEqual([
      {
        id: report.runId,
        source: 'openstates',
        scope: 'indiana:term-history',
        status: 'succeeded',
        counts: expectedCounts,
        watermark: null,
        error: null,
      },
    ]);
  });

  it('a re-run at the same commit is a no-op: nothing written, no updated_at bumped', async () => {
    await run();
    const before = await termRows();
    const again = await run();
    expect(await termRows()).toEqual(before);
    expect(again.counts).toMatchObject({
      inserted: 0,
      updated: 0,
      restored: 0,
      removed: 0,
      unchanged: 8,
      startsConfirmed: 6,
      startsRedated: 0,
    });
    // Only Walker's, Davis's house and McKinley's refused ends (and Walker's start) still print.
    expect(again.changes.map((line) => [line.slug, line.write])).toEqual([
      ['greg-walker', 'none'],
      ['michelle-davis', 'none'],
      ['nick-mckinley', 'none'],
    ]);
  });

  it('a start that returns to an earlier value restores the earlier row with its id', async () => {
    await run();
    const gendaFile = fixtureFileRef('genda').fileName;
    const replaying = createReplayingPeopleRepo();
    // Synthetic: a later commit publishing 2025-11-18 for Genda's start.
    const reverted: PeopleRepoClient = {
      ...replaying,
      fetchFile: async (ref, signal) => {
        const text = await replaying.fetchFile(ref, signal);
        return ref.fileName === gendaFile
          ? text.replace('start_date: 2022-11-09', 'start_date: 2025-11-18')
          : text;
      },
    };
    const report = await run({ peopleRepo: reverted });
    expect(report.counts).toMatchObject({ restored: 1, removed: 1, inserted: 0 });
    const originalId = termIdOf('mark-genda IN-HD-41 2025-11-18');
    expect(await termById(originalId)).toMatchObject({
      startOn: '2025-11-18',
      startSource: 'published',
      removedAt: null,
    });
    expect(await liveTermsOf('mark-genda')).toEqual([
      { startOn: '2025-11-18', endOn: null, startSource: 'published', endSource: 'derived' },
    ]);
  });

  it('--dry-run writes nothing and prints the plan the real run then carries out', async () => {
    const before = await termRows();
    const dry = await withDeletesForbidden(
      database.pool,
      ['terms', 'legislators', 'ingest_runs'],
      () => run({ dryRun: true }),
    );
    expect(await termRows()).toEqual(before);
    expect(await database.db.select({ id: ingestRuns.id }).from(ingestRuns)).toEqual([]);
    expect(dry).toMatchObject({ dryRun: true, runId: null });
    expect(dry.counts).toMatchObject({ inserted: 0, updated: 0, removed: 0, startsRedated: 4 });

    const real = await run();
    expect(real.changes).toEqual(dry.changes);
    expect(real.conflicts).toEqual(dry.conflicts);
  });

  it('a held run lock refuses the run before any request or row', async () => {
    let requests = 0;
    const counting: FetchFunction = (url, init) => {
      requests += 1;
      return replayFetch({ directory: PEOPLE_REPO_FIXTURES_DIRECTORY })(url, init);
    };
    const outcome = await withTryAdvisoryLock(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY, () =>
      run({ peopleRepo: createReplayingPeopleRepo(counting) }).then(
        () => 'ran',
        (error: unknown) => error,
      ),
    );
    expect(outcome).toBeInstanceOf(IngestAlreadyRunningError);
    expect(requests).toBe(0);
    expect(await database.db.select({ id: ingestRuns.id }).from(ingestRuns)).toEqual([]);
  });

  it('marks a stale running indiana: row abandoned once the lock is held', async () => {
    const [stale] = await database.db
      .insert(ingestRuns)
      .values({ source: 'openstates', scope: 'indiana:people', status: 'running' })
      .returning({ id: ingestRuns.id });
    await run();
    const [row] = await database.db
      .select({ status: ingestRuns.status, error: ingestRuns.error })
      .from(ingestRuns)
      .where(eq(ingestRuns.id, stale?.id ?? ''));
    expect(row).toEqual({ status: 'failed', error: ABANDONED_RUN_ERROR });
  });

  it('a file that cannot be fetched fails the run with nothing written', async () => {
    const before = await termRows();
    const walkerUrl = fixtureFileRef('walker').rawUrl.href;
    const missingWalker: FetchFunction = (url, init) =>
      url.href === walkerUrl
        ? Promise.resolve(new Response('404: Not Found', { status: 404 }))
        : replayFetch({ directory: PEOPLE_REPO_FIXTURES_DIRECTORY })(url, init);
    await expect(
      run({ peopleRepo: createReplayingPeopleRepo(missingWalker) }),
    ).rejects.toBeInstanceOf(OpenStatesPeopleRepoUnavailableError);
    expect(await termRows()).toEqual(before);
    const runs = await database.db
      .select({ status: ingestRuns.status, error: ingestRuns.error, counts: ingestRuns.counts })
      .from(ingestRuns);
    expect(runs).toEqual([
      {
        status: 'failed',
        error: expect.stringContaining('OPENSTATES_PEOPLE_REPO_UNAVAILABLE'),
        counts: expect.objectContaining({ inserted: 0, removed: 0, sourceCommit: COMMIT }),
      },
    ]);
  });

  it('an unusable file is a typed failure; the other legislators are still written', async () => {
    const zayRef = fixtureFileRef('zay');
    const gendaRef = fixtureFileRef('genda');
    const replaying = createReplayingPeopleRepo();
    // Synthetic: Genda's file served under Zay's name (its id no longer matches the file name).
    const swapped: PeopleRepoClient = {
      ...replaying,
      fetchFile: (ref, signal) =>
        replaying.fetchFile(ref.fileName === zayRef.fileName ? gendaRef : ref, signal),
    };
    const capturing = createCapturingLogger();
    const report = await run({ peopleRepo: swapped, logger: capturing.logger });
    expect(report.counts).toMatchObject({
      failed: 1,
      failedByKind: { 'source-id-mismatch': 1 },
      legislatorsWithoutTerms: 0,
      startsRedated: 4,
    });
    const warnings = capturing
      .records()
      .filter((record) => record.msg === TERM_HISTORY_LOG_MESSAGES.fileUnusable);
    expect(warnings).toEqual([
      expect.objectContaining({ fileName: zayRef.fileName, issue: 'source-id-mismatch' }),
    ]);
    expect(JSON.stringify(capturing.records())).not.toContain('jurisdiction: ocd');
  });
});
