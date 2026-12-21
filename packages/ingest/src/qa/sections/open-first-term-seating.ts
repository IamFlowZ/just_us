/**
 * OPEN FIRST TERM (M2-17): live Indiana positions seated only through the open-first-term allowance
 * of M2-14 §3.2a, i.e. `heldSeatOnWithOpenFirstTerm` holds and `heldSeatOn` does not. The allowance
 * term is the legislator's earliest live term overall, in the vote's chamber, starting after the vote
 * with its end bound holding. This mirrors the resolver by hand, the same manual invariant
 * `voter-chamber-mismatch.ts` documents; the two sets are disjoint (that check counts positions
 * failing both tests). Also: live open Indiana terms by start source (AC1's flag).
 */
import {
  CHAMBERS,
  type Chamber,
  type DatabaseExecutor,
  TERM_DATE_SOURCES,
  type TermDateSource,
} from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type {
  QaIndianaOpenTermStarts,
  QaOpenFirstTermSeating,
  QaOpenFirstTermSeatingTotals,
} from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

const seatingRowSchema = z.object({
  session: z.string(),
  chamber: z.enum(CHAMBERS),
  legislator_slug: z.string(),
  legislator_name: z.string(),
  term_start_on: z.iso.date(),
  term_start_source: z.enum(TERM_DATE_SOURCES),
  positions: countSchema,
  votes: countSchema,
  earliest_voted_on: z.iso.date(),
  latest_voted_on: z.iso.date(),
});

const openTermStartsRowSchema = z.object({
  start_source: z.enum(TERM_DATE_SOURCES),
  terms: countSchema,
});

/** One (session, chamber, legislator, allowance term) group as read from the database. */
export interface OpenFirstTermSeatingRow {
  readonly session: string;
  readonly chamber: Chamber;
  readonly legislatorSlug: string;
  readonly legislatorName: string;
  readonly termStartOn: string;
  readonly termStartSource: TermDateSource;
  readonly positions: number;
  readonly votes: number;
  readonly earliestVotedOn: string;
  readonly latestVotedOn: string;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** Pure: rows → report entries, sorted by session, chamber, slug, then term start. */
export function summarizeOpenFirstTermSeatings(
  rows: readonly OpenFirstTermSeatingRow[],
): readonly QaOpenFirstTermSeating[] {
  return rows
    .map(
      (row): QaOpenFirstTermSeating => ({
        session: row.session,
        chamber: row.chamber,
        legislatorSlug: row.legislatorSlug,
        legislatorName: row.legislatorName,
        termStartOn: row.termStartOn,
        termStartSource: row.termStartSource,
        positions: row.positions,
        votes: row.votes,
        earliestVotedOn: row.earliestVotedOn,
        latestVotedOn: row.latestVotedOn,
      }),
    )
    .toSorted(
      (left, right) =>
        compareCodeUnits(left.session, right.session) ||
        compareCodeUnits(left.chamber, right.chamber) ||
        compareCodeUnits(left.legislatorSlug, right.legislatorSlug) ||
        compareCodeUnits(left.termStartOn, right.termStartOn),
    );
}

/**
 * One row per allowance-seated live position: the position, its vote, and the allowance term that
 * seats it. Two earliest terms in the vote's chamber can start the same day (different districts);
 * the lateral pick keeps one per position, preferring a published start, so no position counts twice.
 */
const ALLOWANCE_SEATED_POSITIONS = sql`
  select p.id as position_id, v.id as vote_id, v.voted_on, v.chamber,
         s.identifier as session, l.id as legislator_id, l.slug, l.display_name,
         a.start_on, a.start_source
    from vote_positions p
    join votes v on v.id = p.vote_id and v.removed_at is null and v.source = 'openstates'
    join legislative_sessions s on s.id = v.session_id
    join legislators l on l.id = p.legislator_id
    -- the allowance term: earliest live term overall, in the vote's chamber, starting after the
    -- vote, with the end bound holding (heldSeatOnWithOpenFirstTerm)
    cross join lateral (
      select candidate.start_on, candidate.start_source
        from terms candidate
       where candidate.legislator_id = p.legislator_id and candidate.removed_at is null
         and candidate.chamber = v.chamber and candidate.start_on > v.voted_on
         and candidate.start_on = (select min(e.start_on) from terms e
                                    where e.legislator_id = candidate.legislator_id
                                      and e.removed_at is null)
         and (candidate.end_on is null or v.voted_on <= candidate.end_on)
       order by (candidate.start_source = 'published') desc
       limit 1
    ) a
   where p.removed_at is null
     -- and the strict test (heldSeatOn) fails
     and not exists (select 1 from terms t
                      where t.legislator_id = p.legislator_id and t.removed_at is null
                        and t.chamber = v.chamber and t.start_on <= v.voted_on
                        and (t.end_on is null or v.voted_on <= t.end_on))`;

const totalsRowSchema = z.object({
  positions: countSchema,
  votes: countSchema,
  legislators: countSchema,
});

/** Live positions under live Open States votes seated only through the open-first-term allowance. */
export async function readOpenFirstTermSeatings(
  executor: DatabaseExecutor,
): Promise<readonly QaOpenFirstTermSeating[]> {
  const rows = await selectRows(
    executor,
    sql`select session, chamber::text as chamber,
               slug as legislator_slug, display_name as legislator_name,
               start_on::text as term_start_on, start_source::text as term_start_source,
               count(*)::int as positions, count(distinct vote_id)::int as votes,
               min(voted_on)::text as earliest_voted_on, max(voted_on)::text as latest_voted_on
          from (${ALLOWANCE_SEATED_POSITIONS}) seated
         group by 1, 2, 3, 4, 5, 6`,
    seatingRowSchema,
  );
  return summarizeOpenFirstTermSeatings(
    rows.map((row) => ({
      session: row.session,
      chamber: row.chamber,
      legislatorSlug: row.legislator_slug,
      legislatorName: row.legislator_name,
      termStartOn: row.term_start_on,
      termStartSource: row.term_start_source,
      positions: row.positions,
      votes: row.votes,
      earliestVotedOn: row.earliest_voted_on,
      latestVotedOn: row.latest_voted_on,
    })),
  );
}

/**
 * Distinct totals over every group: a roll call several allowance-seated legislators share is one
 * vote, so the groups' vote counts cannot be summed.
 */
export async function readOpenFirstTermSeatingTotals(
  executor: DatabaseExecutor,
): Promise<QaOpenFirstTermSeatingTotals> {
  const [row] = await selectRows(
    executor,
    sql`select count(*)::int as positions, count(distinct vote_id)::int as votes,
               count(distinct legislator_id)::int as legislators
          from (${ALLOWANCE_SEATED_POSITIONS}) seated`,
    totalsRowSchema,
  );
  if (row === undefined) {
    throw new Error('QA open first term: the totals query returned no row');
  }
  return row;
}

/** Live open terms of Open States legislators by start source; zero for a source with none. */
export async function readIndianaOpenTermStarts(
  executor: DatabaseExecutor,
): Promise<QaIndianaOpenTermStarts> {
  const rows = await selectRows(
    executor,
    sql`select t.start_source::text as start_source, count(*)::int as terms
          from terms t
          join legislators l on l.id = t.legislator_id and l.source = 'openstates'
         where t.removed_at is null and t.end_on is null
         group by 1`,
    openTermStartsRowSchema,
  );
  const countOf = (source: TermDateSource): number =>
    rows.find((row) => row.start_source === source)?.terms ?? 0;
  return { derived: countOf('derived'), published: countOf('published') };
}
