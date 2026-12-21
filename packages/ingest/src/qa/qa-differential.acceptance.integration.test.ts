/**
 * M1-08 AC3 / AC10 / AC12 / AC13 (tester): the QA report against numbers computed independently. The
 * database is populated through the real loaders from the recorded fixtures (Indiana's bulk archive,
 * the Congress.gov / House Clerk / senate.gov / congress-legislators replays), the report is
 * collected, and every count it prints is recomputed here with SQL written from the design's
 * definitions (live rows under live parents; removed rows counted on purpose). Then rows are marked
 * removed, hidden under removed parents and unresolved, and the comparison is repeated. QA must also
 * write nothing: a tripwire on every table fails on any write statement.
 */
import {
  bills,
  billVersions,
  ingestRuns,
  sponsorships,
  summaries,
  votePositions,
  votes,
  withTransaction,
} from '@just-us/db';
import { listSchemaTableNames, withDeletesForbidden } from '@just-us/db/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { collectQaReport } from './collect-qa-report.js';
import type { QaReport } from './qa-report.js';
import { populateWorld, withWriteTripwire } from './testing/acceptance-world.js';

const database = useIsolatedTestDatabase();
const NOW = Date.parse('2026-10-02T12:00:00Z');
const CLOCK = { now: (): number => NOW };

/** Tables with a removed_at column (schema.md rule 6). */
const REMOVABLE = [
  'bill_actions',
  'bill_versions',
  'sponsorships',
  'subscriber_districts',
  'terms',
  'vote_positions',
  'votes',
] as const;

type Row = Record<string, unknown>;

async function rows(query: ReturnType<typeof sql>): Promise<readonly Row[]> {
  return (await database.db.execute<Row>(query)).rows;
}

async function count(query: ReturnType<typeof sql>): Promise<number> {
  const [row] = await rows(query);
  return Number(row?.['n']);
}

/** The messages of an error and its causes, outermost first (Drizzle wraps the Postgres error). */
function messageChain(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages.join(' <- ');
}

async function rejectionOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return messageChain(error);
  }
  throw new Error('expected the promise to reject');
}

async function collect(): Promise<QaReport> {
  return collectQaReport({ db: database.db, clock: CLOCK });
}

/** Independent expectation for one table: total, removed, hidden under a removed parent, live. */
async function expectedTable(table: string) {
  const id = sql.identifier(table);
  const total = await count(sql`select count(*)::int as n from ${id}`);
  const removable = (REMOVABLE as readonly string[]).includes(table);
  const removed = removable
    ? await count(sql`select count(*)::int as n from ${id} where removed_at is not null`)
    : null;
  let hidden: number | null = null;
  if (table === 'vote_positions') {
    hidden = await count(
      sql`select count(*)::int as n from vote_positions p where p.removed_at is null
            and exists (select 1 from votes v where v.id = p.vote_id and v.removed_at is not null)`,
    );
  } else if (table === 'summaries') {
    hidden = await count(
      sql`select count(*)::int as n from summaries s
           where exists (select 1 from bill_versions bv where bv.id = s.bill_version_id and bv.removed_at is not null)
              or exists (select 1 from votes v where v.id = s.vote_id and v.removed_at is not null)`,
    );
  }
  return { table, total, removed, hidden, live: total - (removed ?? 0) - (hidden ?? 0) };
}

async function compareTables(report: QaReport): Promise<void> {
  const names = listSchemaTableNames().toSorted();
  expect(report.tables.map((table) => table.table)).toEqual(names);
  for (const name of names) {
    const expected = await expectedTable(name);
    const actual = report.tables.find((table) => table.table === name);
    expect(
      {
        total: actual?.total,
        removed: actual?.removed,
        hidden: actual?.hiddenUnderRemovedParent,
        live: actual?.live,
      },
      name,
    ).toEqual({
      total: expected.total,
      removed: expected.removed,
      hidden: expected.hidden,
      live: expected.live,
    });
    expect(actual?.digest, name).toMatch(/^[0-9a-f]{32}$/);
  }
}

async function compareVotes(report: QaReport): Promise<void> {
  const expected = await rows(sql`
    select v.source::text as source, v.chamber::text as chamber, s.identifier as session,
           v.congress_session::int as congress_session,
           count(*)::int as votes,
           count(*) filter (where v.bill_id is null)::int as without_bill,
           coalesce(sum(p.live), 0)::int as positions,
           coalesce(sum(p.unresolved), 0)::int as unresolved,
           count(*) filter (where coalesce(p.live, 0) = 0)::int as without_positions
      from votes v
      join legislative_sessions s on s.id = v.session_id
      left join lateral (
        select count(*)::int as live, count(*) filter (where vp.legislator_id is null)::int as unresolved
          from vote_positions vp where vp.vote_id = v.id and vp.removed_at is null
      ) p on true
     where v.removed_at is null
     group by 1, 2, 3, 4 order by 1, 2, 3, 4`);
  expect(
    report.votes.map((group) => ({
      source: group.source,
      chamber: group.chamber,
      session: group.session,
      congress_session: group.congressSession,
      votes: group.votes,
      without_bill: group.withoutBill,
      positions: group.positions,
      unresolved: group.unresolvedPositions,
      without_positions: group.votesWithoutPositions,
    })),
  ).toEqual(expected);
  // Removed votes are counted on purpose, per group.
  const removedExpected = await count(
    sql`select count(*)::int as n from votes where removed_at is not null`,
  );
  expect(report.votes.reduce((total, group) => total + group.removedVotes, 0)).toBe(
    removedExpected,
  );
}

async function compareBills(report: QaReport): Promise<void> {
  const expected = await rows(sql`
    select b.level::text as level, b.source::text as source, s.identifier as session, b.bill_type as bill_type,
           count(*)::int as bills,
           count(*) filter (where b.detail_fetched_at is null)::int as partial,
           count(*) filter (where b.detail_fetched_at is not null and not exists (
             select 1 from bill_versions bv where bv.bill_id = b.id and bv.removed_at is null))::int as without_live_versions,
           count(*) filter (where exists (
             select 1 from sponsorships sp where sp.bill_id = b.id and sp.removed_at is null and sp.legislator_id is not null))::int as tracked,
           count(*) filter (where exists (
             select 1 from votes v where v.bill_id = b.id and v.removed_at is null))::int as vote_linked,
           count(*) filter (where b.detail_fetched_at is null and (
             exists (select 1 from sponsorships sp where sp.bill_id = b.id and sp.removed_at is null and sp.legislator_id is not null)
             or exists (select 1 from votes v where v.bill_id = b.id and v.removed_at is null)))::int as partial_linked
      from bills b join legislative_sessions s on s.id = b.session_id
     group by 1, 2, 3, 4 order by 1, 2, 3, 4`);
  expect(
    report.bills.map((group) => ({
      level: group.level,
      source: group.source,
      session: group.session,
      bill_type: group.billType,
      bills: group.bills,
      partial: group.partial,
      without_live_versions: group.withoutLiveVersions,
      tracked: group.withTrackedSponsorship,
      vote_linked: group.voteLinked,
      partial_linked: group.partialLinked,
    })),
  ).toEqual(expected);
}

async function compareUnresolved(report: QaReport): Promise<void> {
  for (const level of ['federal', 'state'] as const) {
    const positions = await rows(sql`
      select count(*) filter (where p.legislator_id is null)::int as unresolved, count(*)::int as total
        from vote_positions p join votes v on v.id = p.vote_id
       where v.removed_at is null and p.removed_at is null and v.level = ${level}`);
    const sponsorships = await rows(sql`
      select count(*) filter (where sp.legislator_id is null)::int as unresolved, count(*)::int as total
        from sponsorships sp join bills b on b.id = sp.bill_id
       where sp.removed_at is null and b.level = ${level}`);
    const rate = (kind: 'positions' | 'sponsorships') =>
      report.unresolved.rates.find((entry) => entry.level === level && entry.kind === kind);
    expect({ unresolved: rate('positions')?.unresolved, total: rate('positions')?.total }).toEqual(
      positions[0],
    );
    expect({
      unresolved: rate('sponsorships')?.unresolved,
      total: rate('sponsorships')?.total,
    }).toEqual(sponsorships[0]);
  }
  // The listed names are exactly the unresolved live positions under live votes, grouped by name.
  const names = await rows(sql`
    select v.source::text as source, s.identifier as session, v.chamber::text as chamber,
           p.voter_name as name, count(*)::int as rows, count(distinct v.id)::int as parents
      from vote_positions p join votes v on v.id = p.vote_id and v.removed_at is null
      join legislative_sessions s on s.id = v.session_id
     where p.removed_at is null and p.legislator_id is null
     group by 1, 2, 3, 4 order by rows desc, name`);
  expect(report.unresolved.voters.map((name) => ({ ...name }))).toEqual(names);
}

async function compareRemovals(report: QaReport): Promise<void> {
  for (const table of REMOVABLE) {
    const expected = await expectedTable(table);
    const actual = report.removals.find((entry) => entry.table === table);
    expect(actual?.removed, table).toBe(expected.removed);
    if (actual?.superseded !== null && actual?.superseded !== undefined) {
      expect(actual.superseded + (actual.vanished ?? 0), table).toBe(actual.removed);
    }
  }
}

/** "Mr./Madam Speaker" positions under live Indiana votes, credited per legislator (independent SQL). */
async function comparePresidingOfficer(report: QaReport): Promise<void> {
  const expected = await rows(sql`
    select s.identifier as session, v.chamber::text as chamber,
           count(*)::int as positions,
           (count(*) filter (where p.legislator_id is null))::int as unresolved,
           coalesce(string_agg(distinct l.display_name, ', ' order by l.display_name), '') as legislators
      from vote_positions p
      join votes v on v.id = p.vote_id and v.removed_at is null and v.source = 'openstates'
      join legislative_sessions s on s.id = v.session_id
      left join legislators l on l.id = p.legislator_id
     where p.removed_at is null and p.voter_name ~* '^(mr|madam|madame)\.? speaker$'
     group by 1, 2 order by 1, 2`);
  expect(
    report.presidingOfficer.map((group) => ({
      session: group.session,
      chamber: group.chamber,
      positions: group.positions,
      unresolved: group.unresolved,
      legislators: group.legislators
        .map((credit) => credit.name)
        .toSorted()
        .join(', '),
    })),
  ).toEqual(expected);
}

/** Per (source, scope): latest status, watermark, last full pass, Last-Modified (independent SQL). */
async function compareRuns(report: QaReport): Promise<void> {
  const iso = (expression: ReturnType<typeof sql>) =>
    sql`to_char(${expression} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const expected = await rows(sql`
    with latest as (
      select distinct on (source, scope) source, scope, status from ingest_runs
       order by source, scope, started_at desc),
    wm as (
      select distinct on (source, scope) source, scope, watermark from ingest_runs
       where status = 'succeeded' and watermark is not null order by source, scope, started_at desc),
    fp as (
      select distinct on (source, scope) source, scope, started_at from ingest_runs
       where status = 'succeeded' and since is null order by source, scope, started_at desc),
    sm as (
      select distinct on (source, scope) source, scope, source_modified_at from ingest_runs
       where status = 'succeeded' and source_modified_at is not null order by source, scope, started_at desc)
    select l.source::text as source, l.scope, l.status::text as status,
           ${iso(sql`wm.watermark`)} as watermark,
           ${iso(sql`fp.started_at`)} as last_full_pass,
           ${iso(sql`sm.source_modified_at`)} as source_modified
      from latest l left join wm using (source, scope) left join fp using (source, scope)
      left join sm using (source, scope)
     order by l.source::text, l.scope`);
  expect(
    report.runs.map((run) => ({
      source: run.source,
      scope: run.scope,
      status: run.latest.status,
      watermark: run.watermark,
      last_full_pass: run.lastFullPassAt,
      source_modified: run.sourceModifiedAt,
    })),
  ).toEqual(expected);
}

/** Indiana's archive URLs come from the stored session payload; every other session has none. */
async function compareSessions(report: QaReport): Promise<void> {
  const expected = await rows(sql`
    select level::text as level, identifier, name, is_active,
           start_on::text as start_on, end_on::text as end_on,
           (select d->>'url' from jsonb_array_elements(coalesce(raw->'downloads', '[]'::jsonb)) d
             where d->>'data_type' = 'csv' limit 1) as bulk_csv_url
      from legislative_sessions order by level, identifier`);
  expect(
    report.sessions.map((session) => ({
      level: session.level,
      identifier: session.identifier,
      name: session.name,
      is_active: session.isActive,
      start_on: session.startOn,
      end_on: session.endOn,
      bulk_csv_url: session.level === 'state' ? session.bulkCsvUrl : null,
    })),
  ).toEqual(
    expected.map((row) => ({
      ...row,
      bulk_csv_url: row['level'] === 'state' ? row['bulk_csv_url'] : null,
    })),
  );
}

/** "Latest source update seen" per scope kind (card AC3), from design §4.5's table, in SQL. */
async function compareLatestUpdateSeen(report: QaReport): Promise<void> {
  const iso = (expression: ReturnType<typeof sql>) =>
    sql`to_char(${expression} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const one = async (query: ReturnType<typeof sql>): Promise<string | null> => {
    const [row] = await rows(query);
    const value = row?.['latest'];
    return typeof value === 'string' ? value : null;
  };
  for (const run of report.runs) {
    let expected: string | null = null;
    const votesScope = /^(federal|senate):votes:(\d+)-(\d)$/.exec(run.scope);
    const billsScope = /^(federal:bills:(\d+))|(indiana:bills:(.+))$/.exec(run.scope);
    if (run.scope.startsWith('federal:members:')) {
      expected = await one(
        sql`select ${iso(sql`max(source_updated_at)`)} as latest from legislators where source = 'congress_gov'`,
      );
    } else if (run.scope === 'indiana:people') {
      expected = await one(
        sql`select ${iso(sql`max(source_updated_at)`)} as latest from legislators where source = 'openstates'`,
      );
    } else if (votesScope !== null) {
      const source = votesScope[1] === 'federal' ? 'congress_gov' : 'senate_gov';
      expected = await one(sql`
        select ${iso(sql`max(v.source_updated_at)`)} as latest
          from votes v join legislative_sessions s on s.id = v.session_id
         where v.removed_at is null and v.source = ${source} and s.identifier = ${votesScope[2] ?? ''}
           and v.congress_session = ${Number(votesScope[3])}`);
    } else if (billsScope !== null) {
      const source = run.scope.startsWith('federal:') ? 'congress_gov' : 'openstates';
      const session = run.scope.startsWith('federal:')
        ? (billsScope[2] ?? '')
        : (billsScope[4] ?? '');
      expected = await one(sql`
        select ${iso(sql`max(b.source_updated_at)`)} as latest
          from bills b join legislative_sessions s on s.id = b.session_id
         where b.source = ${source} and s.identifier = ${session}`);
    } else if (run.scope === 'indiana:sessions') {
      expected = run.sourceModifiedAt;
    }
    expect(run.latestSourceUpdateSeen, run.scope).toBe(expected);
  }
}

async function compareEverything(report: QaReport): Promise<void> {
  await compareTables(report);
  await compareVotes(report);
  await compareBills(report);
  await compareUnresolved(report);
  await compareRemovals(report);
  await comparePresidingOfficer(report);
  await compareRuns(report);
  await compareSessions(report);
  await compareLatestUpdateSeen(report);
}

/**
 * Prints "Mr. Speaker" on one House position in each of `count` Indiana House votes, credited as the
 * loader left them (so the Speaker section has something to read); returns the position ids.
 */
async function printSpeakerPositions(count: number): Promise<readonly string[]> {
  const candidates = await rows(sql`
    select distinct on (v.id) p.id::text as id
      from vote_positions p join votes v on v.id = p.vote_id
     where v.source = 'openstates' and v.chamber = 'house' and v.removed_at is null
       and p.removed_at is null and p.legislator_id is not null
     order by v.id, p.id`);
  const chosen = candidates.slice(0, count).map((row) => String(row['id']));
  for (const id of chosen) {
    await database.db
      .update(votePositions)
      .set({ voterName: 'Mr. Speaker' })
      .where(eq(votePositions.id, id));
  }
  return chosen;
}

describe('QA against independently computed numbers', () => {
  beforeAll(() => undefined);

  it('matches on loader-populated data (Indiana bulk + federal House/Senate replays)', async () => {
    const world = await populateWorld(database.db, database.pool);
    expect(world.indiana.report.exitCode).toBe(0);
    expect(world.federal.report.exitCode).toBe(0);
    await printSpeakerPositions(2);
    const report = await collect();
    expect(report.presidingOfficer.length).toBeGreaterThan(0);
    // The world is not trivial: both levels, both chambers, partial bills created by votes.
    expect(report.votes.map((group) => `${group.source}:${group.chamber}`)).toEqual(
      expect.arrayContaining([
        'openstates:house',
        'openstates:senate',
        'congress_gov:house',
        'senate_gov:senate',
      ]),
    );
    expect(report.bills.some((group) => group.partial > 0)).toBe(true);
    expect(report.bills.some((group) => group.level === 'state' && group.bills > 0)).toBe(true);
    await compareEverything(report);
  }, 120_000);

  it('still matches after rows are removed, hidden under removed parents and unresolved', async () => {
    await populateWorld(database.db, database.pool);
    const before = await collect();

    // 1. An Indiana vote with positions is removed: its live positions become hidden, not live.
    const indianaVote = (
      await database.db
        .select({ id: votes.id })
        .from(votes)
        .where(eq(votes.source, 'openstates'))
        .limit(1)
    )[0];
    expect(indianaVote).toBeDefined();
    const voteId = indianaVote?.id ?? '';
    const positionsOfVote = await database.db
      .select({ id: votePositions.id })
      .from(votePositions)
      .where(eq(votePositions.voteId, voteId));
    expect(positionsOfVote.length).toBeGreaterThan(2);
    // 2. Two of that vote's positions lose their legislator: unresolved, but under a removed vote.
    await database.db
      .update(votePositions)
      .set({ legislatorId: null })
      .where(
        inArray(
          votePositions.id,
          positionsOfVote.slice(0, 2).map((row) => row.id),
        ),
      );
    await database.db
      .update(votes)
      .set({ removedAt: new Date(NOW) })
      .where(eq(votes.id, voteId));

    // 3. Three live positions of another vote lose their legislator (unresolved and counted).
    const otherVote = (
      await database.db
        .select({ id: votes.id })
        .from(votes)
        .where(sql`${votes.source} = 'senate_gov' and ${votes.removedAt} is null`)
        .limit(1)
    )[0];
    const otherPositions = await database.db
      .select({ id: votePositions.id })
      .from(votePositions)
      .where(eq(votePositions.voteId, otherVote?.id ?? ''));
    await database.db
      .update(votePositions)
      .set({ legislatorId: null })
      .where(
        inArray(
          votePositions.id,
          otherPositions.map((row) => row.id),
        ),
      );

    // 4. A removed position, a removed version with a summary under it (hidden), a partial bill.
    await database.db
      .update(votePositions)
      .set({ removedAt: new Date(NOW) })
      .where(
        inArray(
          votePositions.id,
          (
            await database.db
              .select({ id: votePositions.id })
              .from(votePositions)
              .innerJoin(votes, eq(votes.id, votePositions.voteId))
              .where(sql`${votes.source} = 'congress_gov' and ${votes.removedAt} is null`)
              .limit(2)
          ).map((row) => row.id),
        ),
      );
    const version = (
      await database.db.select({ id: billVersions.id }).from(billVersions).limit(1)
    )[0];
    if (version !== undefined) {
      await database.db.insert(summaries).values({
        billVersionId: version.id,
        generator: 'crs',
        headline: 'A summary under a version that is then removed',
        bodyMarkdown: 'body',
        structured: {},
        inputSha256: 'a'.repeat(64),
      });
      await database.db
        .update(billVersions)
        .set({ removedAt: new Date(NOW) })
        .where(eq(billVersions.id, version.id));
    }
    await database.db
      .update(bills)
      .set({ detailFetchedAt: null })
      .where(
        sql`${bills.id} = (select id from bills where level = 'federal' order by source_id limit 1)`,
      );
    // A federal bill the source updated recently: "latest update seen" for the bills scope.
    await database.db
      .update(bills)
      .set({ sourceUpdatedAt: new Date('2026-09-30T08:00:00Z') })
      .where(
        sql`${bills.id} = (select id from bills where level = 'federal' order by source_id desc limit 1)`,
      );

    // 5. "Mr. Speaker" printed in two votes (credited to different people), one vote removed above.
    await printSpeakerPositions(3);
    // 6. Every sponsorship of one Indiana bill loses its legislator (the bill stops being "tracked"),
    //    and the run history gains a later failure, a stale running row and a watermark on a failed
    //    run that must never be read as the scope's watermark.
    await database.db
      .update(sponsorships)
      .set({ legislatorId: null })
      .where(
        sql`${sponsorships.billId} = (select b.id from bills b where b.level = 'state' order by b.id limit 1)`,
      );
    await database.db.insert(ingestRuns).values([
      {
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'failed',
        startedAt: new Date(NOW - 3_600_000),
        finishedAt: new Date(NOW - 3_500_000),
        since: null,
        watermark: new Date('2027-01-01T00:00:00Z'),
        error: 'OPENSTATES_QUOTA_STOP: stopped',
        counts: { failed: 0 },
      },
      {
        source: 'congress_gov',
        scope: 'federal:bills:119',
        status: 'running',
        startedAt: new Date(NOW - 7 * 3_600_000),
        counts: {},
      },
      {
        source: 'senate_gov',
        scope: 'senate:votes:119-2',
        status: 'succeeded',
        startedAt: new Date(NOW - 1_000),
        finishedAt: new Date(NOW),
        since: new Date('2026-09-30T00:00:00Z'),
        watermark: null,
        sourceModifiedAt: null,
        counts: { fetched: 0 },
      },
    ]);

    const after = await collect();
    await compareEverything(after);
    expect(after.runs.find((run) => run.scope === 'indiana:bills:2026')?.latest.status).toBe(
      'failed',
    );
    expect(after.runs.find((run) => run.scope === 'federal:bills:119')?.staleRunning).toBe(1);
    // The removed vote's rows moved from live to hidden; its unresolved positions are not listed.
    const positions = (report: QaReport) =>
      report.tables.find((table) => table.table === 'vote_positions');
    expect(positions(after)?.hiddenUnderRemovedParent).toBeGreaterThanOrEqual(
      positionsOfVote.length - 0,
    );
    expect(positions(after)?.live).toBeLessThan(positions(before)?.live ?? 0);
    // M2-11: the world's Indiana bills already carry their LSA digests; one CRS row is added here.
    const summariesBefore = before.tables.find((table) => table.table === 'summaries')?.total ?? 0;
    expect(after.tables.find((table) => table.table === 'summaries')).toMatchObject({
      total: summariesBefore + 1,
      hiddenUnderRemovedParent: version === undefined ? 0 : 1,
    });
    // The digests of exactly the tables whose liveness changed differ; untouched tables keep theirs.
    const digest = (report: QaReport, table: string) =>
      report.tables.find((entry) => entry.table === table)?.digest;
    for (const changed of ['votes', 'vote_positions', 'summaries', 'bill_versions']) {
      expect(digest(after, changed), changed).not.toBe(digest(before, changed));
    }
    for (const same of ['legislators', 'terms', 'districts', 'sponsorships', 'bill_actions']) {
      expect(digest(after, same), same).toBe(digest(before, same));
    }
  }, 120_000);

  it('two consecutive snapshots of unchanged data are identical but for their timestamp', async () => {
    await populateWorld(database.db, database.pool);
    const first = await collect();
    const second = await collect();
    expect(second).toEqual(first);
  }, 120_000);
});

describe('QA never writes', () => {
  it('completes with a trigger on every table that fails any INSERT, UPDATE, DELETE or TRUNCATE', async () => {
    await populateWorld(database.db, database.pool);
    const report = await withWriteTripwire(database.pool, () =>
      withDeletesForbidden(database.pool, listSchemaTableNames().slice(0, 1), collect),
    ).catch((error: unknown) => {
      // withDeletesForbidden installs its own triggers; the tripwire above is the real check.
      throw error;
    });
    // M1-08's 19 checks plus M2-11's two, M2-14's one, M2-18's two and M2-17's one.
    expect(report.checks).toHaveLength(25);
  }, 120_000);

  it('the tripwire itself works: a write statement is refused while it is installed', async () => {
    await populateWorld(database.db, database.pool);
    const message = await rejectionOf(
      withWriteTripwire(database.pool, () =>
        database.db.execute(sql`update ingest_runs set error = error where false`),
      ),
    );
    expect(message).toMatch(/WRITE ATTEMPTED on ingest_runs \(UPDATE\)/);
  }, 120_000);

  it('reads in one repeatable-read, read-only transaction', async () => {
    await populateWorld(database.db, database.pool);
    const seen: unknown[] = [];
    const spy = new Proxy(database.db, {
      get(target, property, receiver) {
        if (property === 'transaction') {
          const original: unknown = Reflect.get(target, property, receiver);
          if (typeof original !== 'function') {
            throw new Error('Database.transaction is not a function');
          }
          return (run: unknown, config: unknown) => {
            seen.push(config);
            return original.call(target, run, config);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    await collectQaReport({ db: spy, clock: CLOCK });
    expect(seen).toEqual([{ isolationLevel: 'repeatable read', accessMode: 'read only' }]);
  }, 120_000);

  it('a write inside the same kind of transaction really is impossible (the guarantee is real)', async () => {
    await populateWorld(database.db, database.pool);
    const message = await rejectionOf(
      withTransaction(
        database.db,
        async (transaction) => {
          await transaction.execute(sql`update ingest_runs set error = 'x'`);
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      ),
    );
    expect(message).toMatch(/read-only transaction/);
  }, 120_000);
});
