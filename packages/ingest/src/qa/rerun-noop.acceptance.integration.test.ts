/**
 * M1-08 AC4 (tester): re-running an ingest is a no-op, proved independently of the QA digests. QA's
 * digest covers primary keys and live flags; this file hashes every column of every row of every table
 * (`updated_at` included) before and after, so a re-run that merely rewrites a row also fails. It also
 * proves the other half of the claim: a dry run writes nothing, even when a real run would. Federal
 * (members, House, Senate, the crosswalk) and Indiana (the bulk archive) run over the recorded
 * fixtures; the legislators are never deleted.
 */
import { bills, ingestRuns, legislators, seedAll, votes } from '@just-us/db';
import { withDeletesForbidden } from '@just-us/db/testing';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { FIXED_NOW } from '../federal/testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { runHarnessedIngest } from '../indiana/test-support/ingest-harness.js';
import { BULK_TRIMMED_ARCHIVE_PATH } from '../indiana/test-support/recorded-fixtures.js';
import { readRunCounts } from './sections/ingest-runs.js';
import {
  contentDigests,
  populateIndiana,
  runFederalOverFixtures,
} from './testing/acceptance-world.js';

const database = useIsolatedTestDatabase();
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Every table whose rows a re-run could delete, soft-deleting only (design rule 6). */
const NEVER_DELETED = [
  'legislators',
  'terms',
  'legislator_identifiers',
  'bills',
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'votes',
  'vote_positions',
  'summaries',
  'districts',
  'legislative_sessions',
];

type Digests = Awaited<ReturnType<typeof contentDigests>>;

/** Everything but `ingest_runs`, which gains a row per run by design. */
function dataOnly(digests: Digests): Digests {
  return Object.fromEntries(Object.entries(digests).filter(([table]) => table !== 'ingest_runs'));
}

async function runIds(): Promise<ReadonlySet<string>> {
  return new Set(
    (await database.db.select({ id: ingestRuns.id }).from(ingestRuns)).map((row) => row.id),
  );
}

async function newRuns(before: ReadonlySet<string>) {
  const all = await database.db.select().from(ingestRuns);
  return all.filter((row) => !before.has(row.id));
}

/** A run wrote nothing: no insert, update, removal or restoration, and no failure of any kind. */
function expectNoChange(runs: Awaited<ReturnType<typeof newRuns>>): void {
  expect(runs.length).toBeGreaterThan(0);
  for (const run of runs) {
    const counts = readRunCounts(run.counts);
    expect(run.status, run.scope).toBe('succeeded');
    expect(
      {
        inserted: counts.inserted,
        updated: counts.updated,
        removed: counts.removed,
        restored: counts.restored,
        failed: counts.failed,
        failedByKind: counts.failedByKind,
        holdsExpired: counts.holdsExpired,
      },
      run.scope,
    ).toEqual({
      inserted: 0,
      updated: 0,
      removed: 0,
      restored: 0,
      failed: 0,
      failedByKind: {},
      holdsExpired: 0,
    });
  }
}

describe('a federal re-run changes no column of any row', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  async function federal(at: number, only: 'members' | 'votes') {
    const { report } = await runFederalOverFixtures({
      db: database.db,
      pool: database.pool,
      at,
      only,
    });
    expect(report.exitCode, `${only} at ${new Date(at).toISOString()}`).toBe(0);
    return report;
  }

  it('members, House and Senate votes and the crosswalk: an hour later (incremental) and a week later (full pass)', async () => {
    await federal(FIXED_NOW, 'members');
    await federal(FIXED_NOW + 1_000, 'votes');
    const before = await contentDigests(database.db);
    const runsBefore = await runIds();
    expect(before['legislators']?.rows).toBe(11);
    expect((before['votes']?.rows ?? 0) > 0).toBe(true);
    expect((before['vote_positions']?.rows ?? 0) > 0).toBe(true);
    expect((before['legislator_identifiers']?.rows ?? 0) >= 11).toBe(true);

    await withDeletesForbidden(database.pool, NEVER_DELETED, async () => {
      await federal(FIXED_NOW + HOUR_MS, 'members');
      await federal(FIXED_NOW + HOUR_MS + 1_000, 'votes');
      // A week later the latest Senate session is due its full pass: every vote re-fetched, compared.
      await federal(FIXED_NOW + 8 * DAY_MS, 'members');
      await federal(FIXED_NOW + 8 * DAY_MS + 1_000, 'votes');
    });

    expect(dataOnly(await contentDigests(database.db))).toEqual(dataOnly(before));
    const runs = await newRuns(runsBefore);
    // members + (House ×2 sessions, crosswalk, Senate ×2 sessions) twice over.
    expect(runs.map((run) => run.scope).toSorted()).toEqual(
      [
        'federal:identifiers',
        'federal:identifiers',
        'federal:members:119',
        'federal:members:119',
        'federal:votes:119-1',
        'federal:votes:119-1',
        'federal:votes:119-2',
        'federal:votes:119-2',
        'senate:votes:119-1',
        'senate:votes:119-1',
        'senate:votes:119-2',
        'senate:votes:119-2',
      ].toSorted(),
    );
    expectNoChange(runs);

    // Control: the digest is not vacuous. A touched `updated_at` and nothing else changes it.
    const settled = await contentDigests(database.db);
    await database.db.update(legislators).set({ updatedAt: new Date('2030-01-01T00:00:00Z') });
    const touched = await contentDigests(database.db);
    expect(touched['legislators']?.digest).not.toBe(settled['legislators']?.digest);
    expect(touched['legislators']?.rows).toBe(settled['legislators']?.rows);
    expect(touched['votes']).toEqual(settled['votes']);
  }, 180_000);

  it('a dry run over a database that is BEHIND writes nothing, ingest_runs included, yet reports what it would do', async () => {
    await federal(FIXED_NOW, 'members');
    await federal(FIXED_NOW + 1_000, 'votes');
    // Put the data behind the sources: stale Senate hashes, a changed legislator field, and House
    // roll calls a real run would rewrite.
    await database.db
      .update(votes)
      .set({ contentSha256: 'stale' })
      .where(eq(votes.source, 'senate_gov'));
    await database.db
      .update(legislators)
      .set({ displayName: 'Somebody Else' })
      .where(eq(legislators.sourceId, 'Y000064'));
    // House roll calls whose stored copy predates the list's update date and carries another hash.
    await database.db
      .update(votes)
      .set({ sourceUpdatedAt: new Date('2000-01-01T00:00:00Z'), contentSha256: 'stale' })
      .where(eq(votes.source, 'congress_gov'));
    const before = await contentDigests(database.db);
    const runsBefore = await runIds();

    const dryMembers = await runFederalOverFixtures({
      db: database.db,
      pool: database.pool,
      at: FIXED_NOW + HOUR_MS,
      dryRun: true,
      only: 'members',
    });
    const dryVotes = await runFederalOverFixtures({
      db: database.db,
      pool: database.pool,
      at: FIXED_NOW + HOUR_MS + 1_000,
      dryRun: true,
      only: 'votes',
    });

    // Nothing at all changed: not one column of one row, and not a single new ingest_runs row.
    expect(await contentDigests(database.db)).toEqual(before);
    expect(await runIds()).toEqual(runsBefore);
    // ...but the dry runs did the work: they saw the differences a real run would have written.
    const senate = dryVotes.report.steps.filter((step) => step.scope.startsWith('senate:votes:'));
    expect(senate.length).toBe(2);
    expect(senate.reduce((total, step) => total + step.counts.updated, 0)).toBeGreaterThan(0);
    const members = dryMembers.report.steps.find((step) => step.scope === 'federal:members:119');
    expect(members?.counts.updated).toBeGreaterThan(0);
    const house = dryVotes.report.steps.filter((step) => step.scope.startsWith('federal:votes:'));
    expect(
      house.reduce((total, step) => total + step.counts.restored + step.counts.updated, 0),
    ).toBeGreaterThan(0);
  }, 180_000);
});

describe('an Indiana re-run changes no column of any row', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('the same bulk archive twice: identical content digests, and only unchanged work in the second run', async () => {
    const first = await populateIndiana(database.db, '2026-09-28T12:00:00.000Z');
    expect(first.report.exitCode).toBe(0);
    expect(first.report.bills.counts.inserted).toBeGreaterThan(0);
    const before = await contentDigests(database.db);
    const runsBefore = await runIds();
    expect((before['bills']?.rows ?? 0) > 0).toBe(true);
    expect((before['vote_positions']?.rows ?? 0) > 0).toBe(true);

    const second = await withDeletesForbidden(database.pool, NEVER_DELETED, () =>
      populateIndiana(database.db, '2026-09-28T13:00:00.000Z'),
    );
    expect(second.report.exitCode).toBe(0);
    expect(dataOnly(await contentDigests(database.db))).toEqual(dataOnly(before));
    expectNoChange(await newRuns(runsBefore));
  }, 120_000);

  it('a dry run of the archive over a database that is behind writes nothing and reports the difference', async () => {
    await populateIndiana(database.db, '2026-09-28T12:00:00.000Z');
    await database.db.update(bills).set({ title: 'An outdated title' });
    const before = await contentDigests(database.db);

    const dry = await runHarnessedIngest(database.db, {
      now: '2026-09-28T14:00:00.000Z',
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH, dryRun: true },
    });

    expect(dry.report.dryRun).toBe(true);
    expect(await contentDigests(database.db)).toEqual(before);
    expect(dry.report.bills.counts.updated + dry.report.bills.counts.inserted).toBeGreaterThan(0);
    expect(dry.report.bills.runId).toBeNull();
  }, 120_000);

  it('legislators are never deleted by an Indiana re-run, whatever the roster says', async () => {
    await populateIndiana(database.db, '2026-09-28T12:00:00.000Z');
    const [{ count } = { count: 0 }] = await database.db
      .select({ count: sql<number>`count(*)::int` })
      .from(legislators);
    expect(count).toBeGreaterThanOrEqual(150);
    await withDeletesForbidden(
      database.pool,
      ['legislators', 'terms', 'legislator_identifiers'],
      () => populateIndiana(database.db, '2026-09-28T15:00:00.000Z'),
    );
    const [{ count: after } = { count: 0 }] = await database.db
      .select({ count: sql<number>`count(*)::int` })
      .from(legislators);
    expect(after).toBe(count);
  }, 120_000);
});
