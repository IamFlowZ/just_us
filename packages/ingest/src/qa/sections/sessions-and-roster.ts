/**
 * SESSIONS and ROSTER: the stored legislative sessions (with Indiana's bulk CSV archive URL), the
 * Indiana seats on today's Indiana-local date, and the tracked federal delegation.
 */
import { CHAMBERS, type Chamber, type DatabaseExecutor, INDIANA_DISTRICT_CYCLE } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { TRACKED_STATE_CODE } from '../../common/tracked-state.js';
import { congressTermSourceRef } from '../../federal/calendar.js';
import type { QaFederalMember, QaIndianaSeats, QaSession } from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

/** The parts of a stored Open States session payload QA reads; anything malformed reads as none. */
const sessionDownloadsSchema = z
  .object({
    downloads: z
      .array(
        z
          .object({ data_type: z.string().catch(''), url: z.string().catch('') })
          .loose()
          .catch({ data_type: '', url: '' }),
      )
      .catch([]),
  })
  .loose()
  .catch({ downloads: [] });

/** The CSV archive URL of a stored session payload, or null. Pure. */
export function bulkCsvUrlOf(raw: unknown): string | null {
  const parsed = sessionDownloadsSchema.parse(raw ?? {});
  return (
    parsed.downloads.find((download) => download.data_type === 'csv' && download.url !== '')?.url ??
    null
  );
}

const chamberSchema = z.enum(CHAMBERS);

const sessionRowSchema = z.object({
  level: z.enum(['federal', 'state']),
  identifier: z.string(),
  name: z.string(),
  is_active: z.boolean(),
  start_on: z.string().nullable(),
  end_on: z.string().nullable(),
  raw: z.unknown(),
});

/** Every stored session, federal first, then by identifier. */
export async function readSessions(executor: DatabaseExecutor): Promise<readonly QaSession[]> {
  const rows = await selectRows(
    executor,
    sql`select level::text as level, identifier, name, is_active, start_on::text as start_on,
               end_on::text as end_on, raw
          from legislative_sessions
         order by level, identifier`,
    sessionRowSchema,
  );
  return rows.map((row) => ({
    level: row.level,
    identifier: row.identifier,
    name: row.name,
    isActive: row.is_active,
    startOn: row.start_on,
    endOn: row.end_on,
    bulkCsvUrl: row.level === 'state' ? bulkCsvUrlOf(row.raw) : null,
  }));
}

const seatRowSchema = z.object({
  chamber: chamberSchema,
  code: z.string(),
  holders: countSchema,
});

/** One district and how many current holders it has. */
export interface DistrictHolders {
  readonly chamber: Chamber;
  readonly code: string;
  readonly holders: number;
}

/** Pure: per chamber, seats, filled seats, vacant and overfull district codes (codes in input order). */
export function summarizeSeats(districts: readonly DistrictHolders[]): readonly QaIndianaSeats[] {
  return CHAMBERS.map((chamber) => {
    const ofChamber = districts.filter((district) => district.chamber === chamber);
    return {
      chamber,
      seats: ofChamber.length,
      filled: ofChamber.filter((district) => district.holders > 0).length,
      vacantDistricts: ofChamber
        .filter((district) => district.holders === 0)
        .map((district) => district.code),
      overfullDistricts: ofChamber
        .filter((district) => district.holders > 1)
        .map((district) => district.code),
    };
  });
}

/**
 * Indiana's state districts of the current map, each with the Open States legislators holding a
 * live term that covers `indianaDate` ('YYYY-MM-DD', Indiana-local).
 */
export async function readIndianaSeats(
  executor: DatabaseExecutor,
  indianaDate: string,
): Promise<readonly QaIndianaSeats[]> {
  const rows = await selectRows(
    executor,
    sql`select d.chamber::text as chamber, d.code, h.holders
          from districts d
          cross join lateral (
            select count(distinct t.legislator_id)::int as holders
              from terms t
              join legislators l on l.id = t.legislator_id and l.source = 'openstates'
             where t.district_id = d.id
               and t.removed_at is null
               and t.start_on <= ${indianaDate}::date
               and (t.end_on is null or ${indianaDate}::date <= t.end_on)
          ) h
         where d.level = 'state' and d.state = ${TRACKED_STATE_CODE} and d.cycle = ${INDIANA_DISTRICT_CYCLE}
         order by d.chamber, d.number`,
    seatRowSchema,
  );
  return summarizeSeats(rows);
}

const memberRowSchema = z.object({
  name: z.string(),
  chamber: chamberSchema,
  bioguide: z.string().nullable(),
  lis: z.string().nullable(),
});

/**
 * Tracked federal members of `congress`: Congress.gov legislators with a live, open
 * 'congress:{c}' term, with their bioguide and lis identifiers; House first, then by name.
 */
export async function readFederalDelegation(
  executor: DatabaseExecutor,
  congress: number,
): Promise<readonly QaFederalMember[]> {
  const rows = await selectRows(
    executor,
    sql`select distinct on (t.chamber, l.display_name, l.id)
               l.display_name as name, t.chamber::text as chamber,
               b.value as bioguide, s.value as lis
          from legislators l
          join terms t on t.legislator_id = l.id
                      and t.removed_at is null
                      and t.end_on is null
                      and t.source_ref = ${congressTermSourceRef(congress)}
          left join legislator_identifiers b on b.legislator_id = l.id and b.scheme = 'bioguide'
          left join legislator_identifiers s on s.legislator_id = l.id and s.scheme = 'lis'
         where l.source = 'congress_gov'
         order by t.chamber, l.display_name, l.id`,
    memberRowSchema,
  );
  return rows.map((row) => ({ ...row }));
}
