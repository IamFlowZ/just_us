import {
  billActions,
  bills,
  billVersions,
  ingestRuns,
  legislativeSessions,
  legislatorIdentifiers,
  legislators,
  seedAll,
  sponsorships,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { asc, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { OpenStatesSessionNotFoundError } from '../errors.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  BULK_TRIMMED_ARCHIVE_PATH,
  RECORDED_BILL_IDENTIFIERS,
  RECORDED_FORMER_MEMBER_ID,
  TEST_API_KEY,
} from '../test-support/recorded-fixtures.js';

const NOW = '2026-09-27T23:30:00.000Z';
const LATER = '2026-09-27T23:40:00.000Z';
const BILL_FLAGS = { bill: [...RECORDED_BILL_IDENTIFIERS] };
const SOFT_DELETE_TABLES = [
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'vote_positions',
  'votes',
  'terms',
  'legislators',
  'bills',
] as const;

describe('runIndianaIngest over recorded exchanges', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  async function snapshot(): Promise<Record<string, unknown>> {
    const { db } = database;
    return {
      bills: await db
        .select({
          id: bills.id,
          sourceId: bills.sourceId,
          slug: bills.slug,
          title: bills.title,
          latestActionOn: bills.latestActionOn,
        })
        .from(bills)
        .orderBy(asc(bills.sourceId)),
      votes: await db
        .select({
          id: votes.id,
          sourceId: votes.sourceId,
          motionKind: votes.motionKind,
          yes: votes.yesCount,
          removedAt: votes.removedAt,
          sha: votes.contentSha256,
        })
        .from(votes)
        .orderBy(asc(votes.sourceId)),
      positions: await db
        .select({
          id: votePositions.id,
          voteId: votePositions.voteId,
          voterKey: votePositions.voterKey,
          legislatorId: votePositions.legislatorId,
          removedAt: votePositions.removedAt,
        })
        .from(votePositions)
        .orderBy(asc(votePositions.id)),
      sponsorships: await db
        .select({
          id: sponsorships.id,
          sourceKey: sponsorships.sourceKey,
          legislatorId: sponsorships.legislatorId,
          removedAt: sponsorships.removedAt,
        })
        .from(sponsorships)
        .orderBy(asc(sponsorships.id)),
      actions: await db
        .select({
          id: billActions.id,
          sourceKey: billActions.sourceKey,
          removedAt: billActions.removedAt,
        })
        .from(billActions)
        .orderBy(asc(billActions.id)),
      versions: await db
        .select({
          id: billVersions.id,
          sourceKey: billVersions.sourceKey,
          removedAt: billVersions.removedAt,
        })
        .from(billVersions)
        .orderBy(asc(billVersions.id)),
      legislators: await db
        .select({
          id: legislators.id,
          sourceId: legislators.sourceId,
          slug: legislators.slug,
          isActive: legislators.isActive,
        })
        .from(legislators)
        .orderBy(asc(legislators.sourceId)),
      terms: await db
        .select({
          id: terms.id,
          startOn: terms.startOn,
          endOn: terms.endOn,
          removedAt: terms.removedAt,
        })
        .from(terms)
        .orderBy(asc(terms.id)),
    };
  }

  it('loads sessions, the roster with terms, three bills with every child set, votes and positions, hydrates the former member; a re-run is a no-op', async () => {
    const { report, replay } = await runHarnessedIngest(database.db, {
      now: NOW,
      flags: BILL_FLAGS,
    });

    expect(report.exitCode).toBe(0);
    expect(report.session).toBe('2026');
    expect(report.mode).toBe('identifiers');
    expect(report.sessions.status).toBe('succeeded');
    expect(report.people).toMatchObject({
      status: 'succeeded',
      counts: { fetched: 153, skipped: 3, inserted: 150, termsOpened: 150, failed: 0 },
    });
    expect(report.bills).toMatchObject({
      status: 'succeeded',
      counts: {
        fetched: 3,
        inserted: 3,
        failed: 0,
        votesInserted: 7,
        peopleHydrated: 1,
        positionsUnresolved: 0,
        sponsorshipsUnresolved: 0,
        removed: 0,
        restored: 0,
      },
    });
    expect(report.budget.usedThisRun).toBe(7);

    // The key travels only in the header; the one hydration request asks for the former member by id.
    const requests = replay.requests();
    expect(requests).toHaveLength(7);
    for (const request of requests) {
      expect(request.headers.get('x-api-key')).toBe(TEST_API_KEY.reveal());
      expect(request.url.href).not.toContain(TEST_API_KEY.reveal());
    }
    expect(requests.at(-1)?.url.searchParams.getAll('id')).toEqual([RECORDED_FORMER_MEMBER_ID]);

    // AC1: seeded 2026 dates survive Open States' placeholders; exactly one active; downloads in raw.
    const [session2026] = await database.db
      .select()
      .from(legislativeSessions)
      .where(eq(legislativeSessions.identifier, '2026'));
    expect(session2026).toMatchObject({
      startOn: '2025-11-18',
      endOn: '2026-02-27',
      isActive: true,
    });
    expect(JSON.stringify(session2026?.raw)).toContain(
      'https://data.openstates.org/csv/latest/IN_2026_csv_',
    );
    const active = await database.db
      .select({ identifier: legislativeSessions.identifier })
      .from(legislativeSessions)
      .where(eq(legislativeSessions.isActive, true));
    expect(active.map((row) => row.identifier)).toEqual(['2026']);

    // AC2: 150 active legislators with open terms; the former member inactive with no term.
    const people = await database.db.select().from(legislators);
    expect(people).toHaveLength(151);
    expect(people.filter((person) => person.isActive)).toHaveLength(150);
    expect(people.find((person) => person.sourceId === RECORDED_FORMER_MEMBER_ID)).toMatchObject({
      isActive: false,
      displayName: 'Andy Zay',
    });
    const openTerms = await database.db.select().from(terms).where(isNull(terms.endOn));
    expect(openTerms).toHaveLength(150);
    expect(new Set(openTerms.map((term) => term.startOn))).toEqual(new Set(['2025-11-18']));
    expect(
      await database.db
        .select()
        .from(legislatorIdentifiers)
        .where(eq(legislatorIdentifiers.scheme, 'openstates')),
    ).toHaveLength(151);

    // AC3/AC4: natural vote keys, mapped motion kinds, every position attributed.
    const storedVotes = await database.db.select().from(votes).orderBy(asc(votes.sourceId));
    expect(storedVotes.map((vote) => `${vote.sourceId} ${vote.motionKind}`)).toEqual([
      'in:2026:house:rc:10 amendment',
      'in:2026:house:rc:168 passage',
      'in:2026:house:rc:28 passage',
      'in:2026:house:rc:344 passage',
      'in:2026:senate:rc:137 passage',
      'in:2026:senate:rc:231 passage',
      'in:2026:senate:rc:8 passage',
    ]);
    expect(
      await database.db.select().from(votePositions).where(isNull(votePositions.legislatorId)),
    ).toEqual([]);

    // Re-run: same ids and values, nothing inserted, removed or restored, and no DELETE issued.
    const before = await snapshot();
    const again = await withDeletesForbidden(database.pool, [...SOFT_DELETE_TABLES], () =>
      runHarnessedIngest(database.db, { now: LATER, flags: BILL_FLAGS }),
    );
    expect(again.report.exitCode).toBe(0);
    expect(again.report.people.counts).toMatchObject({
      inserted: 0,
      updated: 0,
      unchanged: 150,
      termsOpened: 0,
      termsClosed: 0,
      deactivated: 0,
    });
    expect(again.report.bills.counts).toMatchObject({
      inserted: 0,
      updated: 0,
      unchanged: 3,
      removed: 0,
      restored: 0,
      votesInserted: 0,
      votesChanged: 0,
      votesUnchanged: 7,
      votesRemoved: 0,
      peopleHydrated: 0,
    });
    expect(await snapshot()).toEqual(before);
  });

  it('loads the trimmed real bulk archive, then the API refresh of the same bills updates the same rows', async () => {
    const bulk = await runHarnessedIngest(database.db, {
      now: NOW,
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(bulk.report.exitCode).toBe(0);
    expect(bulk.report.mode).toBe('bulk');
    expect(bulk.report.bills).toMatchObject({
      watermark: '2026-09-27T23:05:57.623Z',
      counts: {
        fetched: 3,
        inserted: 3,
        votesInserted: 7,
        peopleHydrated: 1,
        positionsUnresolved: 0,
      },
    });
    // Sessions and people only: the archive itself costs no Open States request.
    expect(bulk.report.budget.usedThisRun).toBe(6);
    const afterBulk = await snapshot();

    const api = await runHarnessedIngest(database.db, { now: LATER, flags: BILL_FLAGS });
    expect(api.report.bills.counts).toMatchObject({
      inserted: 0,
      removed: 0,
      restored: 0,
      votesInserted: 0,
      votesRemoved: 0,
    });
    const afterApi = await snapshot();
    const ids = (rows: unknown): unknown => (rows as { id: string }[]).map((row) => row.id);
    for (const table of [
      'bills',
      'votes',
      'positions',
      'sponsorships',
      'actions',
      'versions',
    ] as const) {
      expect(ids(afterApi[table])).toEqual(ids(afterBulk[table]));
    }
  });

  it("people counts: 'restored' counts legislators only, a restored term once in termsRestored", async () => {
    await runHarnessedIngest(database.db, { now: NOW, flags: BILL_FLAGS });
    // Synthetic: a source correction had marked one seat's term removed; the next run (same
    // Indiana-local day, so its derived start is that date) observes the seat again.
    const [term] = await database.db.select({ id: terms.id }).from(terms).limit(1);
    await database.db
      .update(terms)
      .set({ removedAt: new Date(NOW), startOn: '2026-09-27' })
      .where(eq(terms.id, term?.id ?? ''));

    const { report } = await runHarnessedIngest(database.db, { now: LATER, flags: BILL_FLAGS });
    expect(report.people.counts).toMatchObject({ restored: 0, termsRestored: 1 });
    const [restored] = await database.db
      .select({ removedAt: terms.removedAt, endOn: terms.endOn })
      .from(terms)
      .where(eq(terms.id, term?.id ?? ''));
    expect(restored).toEqual({ removedAt: null, endOn: null });
  });

  it('a dry run writes nothing; an unknown --session is rejected; the daily budget stops the run cleanly (exit 75)', async () => {
    const dry = await runHarnessedIngest(database.db, {
      now: NOW,
      flags: { ...BILL_FLAGS, dryRun: true },
    });
    expect(dry.report).toMatchObject({ exitCode: 0, dryRun: true, wouldHydratePersonIds: 1 });
    expect(dry.report.bills).toMatchObject({
      runId: null,
      counts: { fetched: 3, failed: 0, positionsUnresolved: 1 },
    });
    expect(dry.report.budget.usedThisRun).toBe(6);
    expect(await database.db.select().from(ingestRuns)).toEqual([]);
    expect(await database.db.select().from(legislators)).toEqual([]);
    expect(await database.db.select().from(bills)).toEqual([]);

    await expect(
      runHarnessedIngest(database.db, { now: NOW, flags: { session: '2019x', full: true } }),
    ).rejects.toThrow(OpenStatesSessionNotFoundError);
    const afterMissing = await database.db.select().from(ingestRuns);
    expect(afterMissing.map((run) => `${run.scope} ${run.status}`)).toEqual([
      'indiana:sessions succeeded',
    ]);

    const { report } = await runHarnessedIngest(database.db, {
      now: LATER,
      flags: BILL_FLAGS,
      dailyBudget: 3,
    });
    expect(report.exitCode).toBe(75);
    expect(report.stop).toMatchObject({ kind: 'client-daily-budget' });
    expect(report.people.status).toBe('stopped');
    expect(report.bills.status).toBe('skipped');
    const runs = await database.db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.startedAt, new Date(LATER)))
      .orderBy(asc(ingestRuns.scope));
    expect(
      runs.map((run) => [
        run.scope,
        run.status,
        (run.counts as { apiRequests?: number }).apiRequests,
      ]),
    ).toEqual([
      ['indiana:people', 'failed', 2],
      ['indiana:sessions', 'succeeded', 1],
    ]);
    expect(runs[0]?.error).toBe(
      'OPENSTATES_QUOTA_STOP: client-daily-budget; resets at 2026-09-28T00:00:00.000Z',
    );
  });
});
