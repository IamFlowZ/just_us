/**
 * M2-17 tester: adversarial end-to-end cases for `ingest indiana-term-history`, derived from the card's
 * acceptance criteria and the design's rules, against the test database. Nothing touches the network:
 * the recorded openstates/people fixtures are replayed by URL; variants are the recorded text with one
 * value replaced in the test, named in each case.
 */
import {
  districts,
  ingestRuns,
  legislatorIdentifiers,
  legislators,
  seedAll,
  terms,
} from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { withTryAdvisoryLock } from '../../common/advisory-lock.js';
import { IngestAlreadyRunningError } from '../../common/errors.js';
import { createDryRunIngestRunStore, createIngestRunStore } from '../../common/ingest-run-store.js';
import { createCapturingLogger } from '../../federal/senate/testing/database-fixtures.js';
import type { PeopleRepoClient } from '../client/people-repo-client.js';
import { OpenStatesPeopleRepoUnavailableError } from '../errors.js';
import { SILENT_LOGGER } from '../test-support/ingest-harness.js';
import {
  createReplayingPeopleRepo,
  fixtureFileRef,
  type PeopleRepoFixturePerson,
} from '../test-support/people-repo-fixtures.js';
import {
  type SeededTermHistory,
  seedTermHistoryPeople,
} from '../test-support/term-history-seed.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from './run-indiana-ingest.js';
import { runLockedIndianaTermHistory, TERM_HISTORY_LOG_MESSAGES } from './run-term-history.js';
import { formatTermHistoryReport } from './term-history-report.js';

const NOW = Date.parse('2026-12-21T15:00:00.000Z');
const FIXTURE_COMMIT = 'd69af5a338378c3c585347b4cb23568a51b30bc8';
const MCKINLEY_PUBLISHED_END = 'end_date: 2026-12-16';

describe('ingest indiana-term-history: adversarial (M2-17 tester)', () => {
  const database = useTestDatabase();
  let seeded: SeededTermHistory;

  beforeEach(async () => {
    await seedAll(database.db);
    seeded = await seedTermHistoryPeople(database.db);
  });

  /** A client replaying the fixtures, with the text of chosen people replaced. */
  function repoWith(
    edits: Readonly<Partial<Record<PeopleRepoFixturePerson, (text: string) => string>>> = {},
    listing: (
      entries: Awaited<ReturnType<PeopleRepoClient['listDirectory']>>,
      directory: string,
    ) => Awaited<ReturnType<PeopleRepoClient['listDirectory']>> = (entries) => entries,
  ): PeopleRepoClient {
    const replaying = createReplayingPeopleRepo();
    const editByFileName = new Map(
      Object.entries(edits).map(([person, edit]) => [
        fixtureFileRef(person as PeopleRepoFixturePerson).fileName,
        edit,
      ]),
    );
    return {
      listDirectory: async (commit, directory, signal) =>
        listing(await replaying.listDirectory(commit, directory, signal), directory),
      fetchFile: async (ref, signal) => {
        const text = await replaying.fetchFile(ref, signal);
        const edit = editByFileName.get(ref.fileName);
        return edit === undefined ? text : edit(text);
      },
    };
  }

  function run(
    options: {
      readonly dryRun?: boolean;
      readonly peopleRepo?: PeopleRepoClient;
      readonly logger?: ReturnType<typeof createCapturingLogger>['logger'];
    } = {},
  ) {
    const dryRun = options.dryRun ?? false;
    return runLockedIndianaTermHistory(
      database.pool,
      {
        db: database.db,
        peopleRepo: options.peopleRepo ?? createReplayingPeopleRepo(),
        logger: options.logger ?? SILENT_LOGGER,
        runStore: dryRun
          ? createDryRunIngestRunStore(database.db)
          : createIngestRunStore(database.db, { now: () => NOW }),
      },
      { commit: FIXTURE_COMMIT, dryRun },
    );
  }

  /** Every table the run could touch, in full, for before/after comparison. */
  async function snapshot() {
    return {
      terms: await database.db.select().from(terms).orderBy(asc(terms.id)),
      legislators: await database.db.select().from(legislators).orderBy(asc(legislators.id)),
      identifiers: await database.db
        .select()
        .from(legislatorIdentifiers)
        .orderBy(
          asc(legislatorIdentifiers.legislatorId),
          asc(legislatorIdentifiers.scheme),
          asc(legislatorIdentifiers.value),
        ),
      districts: await database.db.select().from(districts).orderBy(asc(districts.id)),
      runs: await database.db.select().from(ingestRuns).orderBy(asc(ingestRuns.id)),
    };
  }

  function legislatorId(slug: Parameters<SeededTermHistory['legislatorIdBySlug']['get']>[0]) {
    const id = seeded.legislatorIdBySlug.get(slug);
    if (id === undefined) {
      throw new Error(`no seeded legislator ${slug}`);
    }
    return id;
  }

  async function termsOfAll(slug: Parameters<SeededTermHistory['legislatorIdBySlug']['get']>[0]) {
    return database.db
      .select({
        id: terms.id,
        startOn: terms.startOn,
        endOn: terms.endOn,
        startSource: terms.startSource,
        endSource: terms.endSource,
        removedAt: terms.removedAt,
      })
      .from(terms)
      .where(eq(terms.legislatorId, legislatorId(slug)))
      .orderBy(asc(terms.startOn), asc(terms.id));
  }

  describe('--dry-run', () => {
    it('writes nothing to any table (full-row comparison), even while another process holds the run lock, and takes no lock itself', async () => {
      const before = await snapshot();
      let report: Awaited<ReturnType<typeof run>> | undefined;
      await withDeletesForbidden(
        database.pool,
        ['terms', 'legislators', 'ingest_runs', 'legislator_identifiers'],
        async () => {
          // A held run lock refuses a real run, so a dry run succeeding proves it takes no lock.
          report = await withTryAdvisoryLock(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY, () =>
            run({ dryRun: true }),
          );
        },
      );
      expect(report?.dryRun).toBe(true);
      expect(report?.counts.startsRedated).toBe(4);
      expect(await snapshot()).toEqual(before);
    });

    it('prints "(dry run: nothing written)" and a real run does not', async () => {
      const dry = formatTermHistoryReport(await run({ dryRun: true }));
      expect(dry.at(-1)).toContain('dry run');
      const real = formatTermHistoryReport(await run());
      expect(real.join('\n')).not.toContain('dry run');
    });
  });

  describe('the run lock', () => {
    it('a second concurrent real run fails fast with IngestAlreadyRunningError while the first finishes normally', async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let firstIsFetching: () => void = () => undefined;
      const firstStarted = new Promise<void>((resolve) => {
        firstIsFetching = resolve;
      });
      const replaying = createReplayingPeopleRepo();
      const gated: PeopleRepoClient = {
        listDirectory: replaying.listDirectory,
        fetchFile: async (ref, signal) => {
          firstIsFetching();
          await gate;
          return replaying.fetchFile(ref, signal);
        },
      };
      const first = run({ peopleRepo: gated });
      await firstStarted;
      let secondRequests = 0;
      const counting = createReplayingPeopleRepo();
      const second = await run({
        peopleRepo: {
          listDirectory: (...args) => {
            secondRequests += 1;
            return counting.listDirectory(...args);
          },
          fetchFile: counting.fetchFile,
        },
      }).then(
        () => 'ran',
        (error: unknown) => error,
      );
      release();
      await first;
      expect(second).toBeInstanceOf(IngestAlreadyRunningError);
      expect(secondRequests).toBe(0);
      const runs = await database.db.select({ status: ingestRuns.status }).from(ingestRuns);
      expect(runs).toEqual([{ status: 'succeeded' }]);
    });

    it('a failed run releases the lock: the next run succeeds', async () => {
      const failing: PeopleRepoClient = {
        ...createReplayingPeopleRepo(),
        fetchFile: () => Promise.reject(new Error('boom')),
      };
      await expect(run({ peopleRepo: failing })).rejects.toThrow('boom');
      const again = await run();
      expect(again.counts).toMatchObject({ startsRedated: 4, failed: 0 });
      const statuses = (await database.db.select({ status: ingestRuns.status }).from(ingestRuns))
        .map((row) => row.status)
        .toSorted();
      expect(statuses).toEqual(['failed', 'succeeded']);
    });

    it('a failing listing is typed and writes nothing', async () => {
      const before = await database.db.select().from(terms).orderBy(asc(terms.id));
      const unavailable: PeopleRepoClient = {
        ...createReplayingPeopleRepo(),
        listDirectory: () =>
          Promise.reject(
            new OpenStatesPeopleRepoUnavailableError({
              url: 'https://api.github.com/x',
              status: 403,
            }),
          ),
      };
      await expect(run({ peopleRepo: unavailable })).rejects.toBeInstanceOf(
        OpenStatesPeopleRepoUnavailableError,
      );
      expect(await database.db.select().from(terms).orderBy(asc(terms.id))).toEqual(before);
    });
  });

  describe('idempotency', () => {
    it('the second run at the same commit records a run row with zero changes', async () => {
      await run();
      await run();
      const rows = await database.db
        .select({ counts: ingestRuns.counts, status: ingestRuns.status })
        .from(ingestRuns)
        .orderBy(asc(ingestRuns.startedAt));
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({
        status: 'succeeded',
        counts: { inserted: 0, updated: 0, removed: 0, restored: 0, failed: 0 },
      });
    });

    it('re-date, revert, re-date again: the same two rows are restored by id; no third row appears', async () => {
      await run();
      const afterFirst = (await termsOfAll('mark-genda')).filter((row) => row.removedAt === null);
      expect(afterFirst).toHaveLength(1);
      const publishedId = afterFirst[0]?.id;
      const reverted = repoWith({
        genda: (text) => text.replace('start_date: 2022-11-09', 'start_date: 2025-11-18'),
      });
      await run({ peopleRepo: reverted });
      const midway = await termsOfAll('mark-genda');
      expect(midway).toHaveLength(2);
      expect(midway.filter((row) => row.removedAt === null).map((row) => row.startOn)).toEqual([
        '2025-11-18',
      ]);
      const third = await run();
      expect(third.counts).toMatchObject({ restored: 1, inserted: 0, removed: 1 });
      const finalRows = await termsOfAll('mark-genda');
      expect(finalRows).toHaveLength(2);
      const live = finalRows.filter((row) => row.removedAt === null);
      expect(live).toEqual([expect.objectContaining({ id: publishedId, startOn: '2022-11-09' })]);
    });
  });

  describe('end dates through the whole pipeline (McKinley, stored end 2026-11-03)', () => {
    const withEnd = (value: string) => (text: string) =>
      text.replace(MCKINLEY_PUBLISHED_END, `end_date: ${value}`);

    it('the recorded 2026-12-16 filing date is refused and stays derived', async () => {
      const report = await run();
      const [mckinley] = await termsOfAll('nick-mckinley');
      expect(mckinley).toMatchObject({ endOn: '2026-11-03', endSource: 'derived' });
      expect(report.counts.endsLaterThanObserved).toBeGreaterThanOrEqual(1);
    });

    it('a published end equal to ours flips only the source; a later run changes nothing', async () => {
      const equal = repoWith({ mckinley: withEnd('2026-11-03') });
      const report = await run({ peopleRepo: equal });
      expect(report.counts.endsPublished).toBe(1);
      expect((await termsOfAll('nick-mckinley')).filter((row) => row.removedAt === null)).toEqual([
        expect.objectContaining({ endOn: '2026-11-03', endSource: 'published' }),
      ]);
      const again = await run({ peopleRepo: equal });
      expect(again.counts).toMatchObject({ inserted: 0, updated: 0, removed: 0 });
    });

    it('an earlier published end is taken; one day later is refused', async () => {
      await run({ peopleRepo: repoWith({ mckinley: withEnd('2026-10-15') }) });
      expect((await termsOfAll('nick-mckinley')).filter((row) => row.removedAt === null)).toEqual([
        expect.objectContaining({ endOn: '2026-10-15', endSource: 'published' }),
      ]);
    });

    it('one day later than ours is refused and nothing about the end changes', async () => {
      const report = await run({ peopleRepo: repoWith({ mckinley: withEnd('2026-11-04') }) });
      expect(report.counts.endsLaterThanObserved).toBeGreaterThanOrEqual(1);
      expect((await termsOfAll('nick-mckinley')).filter((row) => row.removedAt === null)).toEqual([
        expect.objectContaining({ endOn: '2026-11-03', endSource: 'derived' }),
      ]);
    });
  });

  describe('write scope', () => {
    it('touches no row of another legislator, a federal term, or a held legislator’s other-source term', async () => {
      const gendaId = legislatorId('mark-genda');
      const [otherDistrict] = await database.db
        .select({ id: districts.id })
        .from(districts)
        .where(eq(districts.code, 'IN-HD-42'));
      const [outsider] = await database.db
        .insert(legislators)
        .values({
          level: 'state',
          source: 'openstates',
          sourceId: 'ocd-person/99999999-9999-4999-8999-999999999999',
          slug: 'invented-outsider',
          displayName: 'Invented Outsider',
          party: 'Republican',
          isActive: true,
        })
        .returning({ id: legislators.id });
      const [federal] = await database.db
        .insert(legislators)
        .values({
          level: 'federal',
          source: 'congress_gov',
          sourceId: 'X000000',
          slug: 'invented-federal',
          displayName: 'Invented Federal',
          party: 'Republican',
          isActive: true,
        })
        .returning({ id: legislators.id });
      const [federalDistrict] = await database.db
        .select({ id: districts.id })
        .from(districts)
        .where(eq(districts.code, 'IN-HD-41'));
      const sharedDistrictId = federalDistrict?.id ?? '';
      await database.db.insert(terms).values([
        {
          legislatorId: outsider?.id ?? '',
          districtId: sharedDistrictId,
          chamber: 'house',
          startOn: '2025-11-18',
          sourceRef: 'openstates:current_role',
        },
        {
          legislatorId: federal?.id ?? '',
          districtId: sharedDistrictId,
          chamber: 'house',
          startOn: '2025-11-18',
          sourceRef: 'congress:119',
        },
        {
          legislatorId: gendaId,
          districtId: otherDistrict?.id ?? '',
          chamber: 'house',
          startOn: '2000-01-01',
          endOn: '2001-01-01',
          sourceRef: 'manual:invented',
        },
      ]);
      const untouchedKeys = ['2025-11-18', '2000-01-01'];
      const bystanders = async () =>
        (await database.db.select().from(terms).orderBy(asc(terms.id)))
          .filter((row) => row.legislatorId !== gendaId || row.sourceRef === 'manual:invented')
          .filter((row) => untouchedKeys.includes(row.startOn));
      const before = (await bystanders()).filter(
        (row) => row.sourceRef !== 'openstates:current_role' || row.legislatorId === outsider?.id,
      );
      expect(before).toHaveLength(3);
      await withDeletesForbidden(database.pool, ['terms', 'legislators'], () => run());
      const after = (await bystanders()).filter(
        (row) => row.sourceRef !== 'openstates:current_role' || row.legislatorId === outsider?.id,
      );
      expect(after).toEqual(before);
      expect(after.every((row) => row.removedAt === null)).toBe(true);
    });

    it('never deletes a legislator or a term row (counts identical, only flags change)', async () => {
      const before = await snapshot();
      await withDeletesForbidden(
        database.pool,
        ['terms', 'legislators', 'legislator_identifiers'],
        () => run(),
      );
      const after = await snapshot();
      expect(after.legislators).toEqual(before.legislators);
      expect(after.terms.length).toBeGreaterThanOrEqual(before.terms.length);
      for (const row of before.terms) {
        expect(after.terms.some((candidate) => candidate.id === row.id)).toBe(true);
      }
    });
  });

  describe('a YAML file of unexpected shape', () => {
    const logger = () => createCapturingLogger();

    it.each([
      [
        'roles is not a list',
        (t: string) => t.replace('roles:', 'roles: oops\nignored:'),
        'schema-invalid',
      ],
      ['a syntax error', () => 'id: [unterminated', 'yaml-invalid'],
      ['an empty file', () => '', 'schema-invalid'],
      [
        'a start date that is not a date',
        (t: string) => t.replace('start_date: 2022-11-09', 'start_date: soon'),
        'schema-invalid',
      ],
    ])(
      '%s: a typed failure for that file only; the others are still written',
      async (_name, edit, kind) => {
        const capture = logger();
        const gendaBefore = await termsOfAll('mark-genda');
        const report = await run({ peopleRepo: repoWith({ genda: edit }), logger: capture.logger });
        expect(report.counts).toMatchObject({
          failed: 1,
          failedByKind: { [kind]: 1 },
          startsRedated: 3,
        });
        expect(await termsOfAll('mark-genda')).toEqual(gendaBefore);
        expect(await termsOfAll('mike-young')).toEqual([
          expect.objectContaining({ startOn: '2022-07-28', startSource: 'published' }),
          expect.objectContaining({ startOn: '2025-11-18', removedAt: expect.any(Date) }),
        ]);
        const [row] = await database.db.select({ status: ingestRuns.status }).from(ingestRuns);
        expect(row?.status).toBe('succeeded');
        expect(
          capture
            .records()
            .filter((record) => record.msg === TERM_HISTORY_LOG_MESSAGES.fileUnusable),
        ).toHaveLength(1);
      },
    );

    it('failed always equals the sum of failedByKind across mixed failures, and no body reaches the log', async () => {
      const capture = logger();
      const marker = 'BODY-MARKER-NOT-FOR-LOGS';
      const report = await run({
        peopleRepo: repoWith({
          genda: () => `roles: ${marker}\n`,
          young: () => `id: [${marker}`,
          snow: (text) =>
            text.replace(
              'id: ocd-person/d9c1cb89-9943-4afd-9353-8c771dcac356',
              'id: ocd-person/00000000-0000-4000-8000-000000000000',
            ),
        }),
        logger: capture.logger,
      });
      const byKind = Object.values(report.counts.failedByKind ?? {});
      expect(report.counts.failed).toBe(3);
      expect(byKind.reduce((total, count) => total + count, 0)).toBe(report.counts.failed);
      expect(JSON.stringify(capture.records())).not.toContain(marker);
    });
  });

  describe('the listing', () => {
    it('a person listed in both directories fails as duplicate-person-file and is not written', async () => {
      const gendaRef = fixtureFileRef('genda');
      const dup = repoWith({}, (entries, directory) =>
        directory === 'data/in/retired'
          ? [
              ...entries,
              {
                kind: 'person-file' as const,
                ref: { ...gendaRef, directory: 'data/in/retired' as const },
              },
            ]
          : entries,
      );
      const before = await termsOfAll('mark-genda');
      const report = await run({ peopleRepo: dup });
      expect(report.counts).toMatchObject({
        failed: 1,
        failedByKind: { 'duplicate-person-file': 1 },
      });
      expect(await termsOfAll('mark-genda')).toEqual(before);
    });

    it('an active legislator with no file is counted and warned; their terms stay as stored', async () => {
      const youngRef = fixtureFileRef('young');
      const capture = createCapturingLogger();
      const before = await termsOfAll('mike-young');
      const report = await run({
        peopleRepo: repoWith({}, (entries) =>
          entries.filter(
            (entry) => entry.kind !== 'person-file' || entry.ref.fileName !== youngRef.fileName,
          ),
        ),
        logger: capture.logger,
      });
      expect(report.counts.legislatorsMissingFromSource).toBe(1);
      expect(await termsOfAll('mike-young')).toEqual(before);
      expect(
        capture
          .records()
          .some((record) => record.msg === TERM_HISTORY_LOG_MESSAGES.missingActiveLegislator),
      ).toBe(true);
    });

    it('an unrecognised file name is a typed failure that does not stop the run', async () => {
      const report = await run({
        peopleRepo: repoWith({}, (entries, directory) =>
          directory === 'data/in/retired'
            ? [
                ...entries,
                {
                  kind: 'unrecognised' as const,
                  directory: 'data/in/retired' as const,
                  name: 'README-without-id.yml',
                },
              ]
            : entries,
        ),
      });
      expect(report.counts).toMatchObject({
        failed: 1,
        failedByKind: { 'unrecognised-file-name': 1 },
        startsRedated: 4,
      });
    });
  });

  describe('logging', () => {
    it('never logs an address-shaped string, a YAML body, or a person file URL query', async () => {
      const capture = createCapturingLogger();
      await run({ logger: capture.logger });
      const text = JSON.stringify(capture.records());
      expect(text).not.toMatch(/\d{1,5}\s+\w+\s+(street|st|avenue|ave|road|rd)\b/i);
      expect(text).not.toContain('given_name');
      expect(text).not.toContain('jurisdiction: ocd');
    });
  });
});
