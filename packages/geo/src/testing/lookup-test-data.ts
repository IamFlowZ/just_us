/**
 * Geo's integration-test data: the synthetic Statehouse roster, district-map helpers and table
 * snapshots. The generic row builders moved to `@just-us/db/testing` (M2-05) and are re-exported
 * here so geo's tests import them from one place, as before.
 */
import {
  type Chamber,
  type DatabaseExecutor,
  districts,
  type GovernmentLevel,
  INDIANA_DISTRICT_CYCLE,
} from '@just-us/db';
import {
  findDistrictId,
  insertTestLegislator,
  insertTestTerm,
  listSchemaTableNames,
  singleRow,
} from '@just-us/db/testing';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

export {
  findDistrictId,
  findSessionId,
  insertTestBill,
  insertTestLegislator,
  insertTestTerm,
  insertTestVote,
  removeTestTerm,
  removeTestVote,
  replaceTestSponsorships,
  replaceTestVotePositions,
  type TestBillInput,
  type TestLegislatorInput,
  type TestSponsorshipInput,
  type TestTermInput,
  type TestVoteInput,
  type TestVotePositionInput,
} from '@just-us/db/testing';

/** Inserts a `districts` row copied from a seeded one into another cycle (a future map). */
export async function insertDistrictInCycle(
  db: DatabaseExecutor,
  code: string,
  cycle: string,
): Promise<string> {
  const [seeded] = await db
    .select()
    .from(districts)
    .where(and(eq(districts.code, code), eq(districts.cycle, INDIANA_DISTRICT_CYCLE)));
  if (seeded === undefined) {
    throw new Error(`district ${code} is not seeded`);
  }
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...copy } = seeded;
  const inserted = await db
    .insert(districts)
    .values({ ...copy, cycle })
    .returning({ id: districts.id });
  return singleRow(inserted, `district ${code} (cycle ${cycle})`).id;
}

/** Points a seeded district at another Census GEOID (a stale or corrupted seed). */
export async function setDistrictCensusGeoid(
  db: DatabaseExecutor,
  code: string,
  censusGeoid: string | null,
): Promise<void> {
  await db
    .update(districts)
    .set({ censusGeoid })
    .where(and(eq(districts.code, code), eq(districts.cycle, INDIANA_DISTRICT_CYCLE)));
}

/** One seat of the synthetic Statehouse roster. */
interface RosterEntry {
  readonly key: StatehouseRosterKey;
  readonly slug: string;
  readonly displayName: string;
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly districtCode: string;
  readonly startOn: string;
  readonly party: string;
}

/** Keys of the five synthetic legislators who represent the Statehouse. */
export const STATEHOUSE_ROSTER_KEYS = [
  'representative',
  'seniorSenator',
  'juniorSenator',
  'stateSenator',
  'stateRepresentative',
] as const;

/** One of {@link STATEHOUSE_ROSTER_KEYS}. */
export type StatehouseRosterKey = (typeof STATEHOUSE_ROSTER_KEYS)[number];

const STATEHOUSE_ROSTER: ReadonlyArray<RosterEntry> = [
  {
    key: 'representative',
    slug: 'test-representative-cd-07',
    displayName: 'Test Representative CD-07',
    level: 'federal',
    chamber: 'house',
    districtCode: 'IN-CD-07',
    startOn: '2025-01-03',
    party: 'Democratic',
  },
  {
    key: 'seniorSenator',
    slug: 'test-senator-class-iii',
    displayName: 'Test Senator Class III',
    level: 'federal',
    chamber: 'senate',
    districtCode: 'IN-US-SEN',
    startOn: '2023-01-03',
    party: 'Republican',
  },
  {
    key: 'juniorSenator',
    slug: 'test-senator-class-i',
    displayName: 'Test Senator Class I',
    level: 'federal',
    chamber: 'senate',
    districtCode: 'IN-US-SEN',
    startOn: '2025-01-03',
    party: 'Republican',
  },
  {
    key: 'stateSenator',
    slug: 'test-state-senator-sd-46',
    displayName: 'Test State Senator SD-46',
    level: 'state',
    chamber: 'senate',
    districtCode: 'IN-SD-46',
    startOn: '2022-11-09',
    party: 'Democratic',
  },
  {
    key: 'stateRepresentative',
    slug: 'test-state-representative-hd-97',
    displayName: 'Test State Representative HD-97',
    level: 'state',
    chamber: 'house',
    districtCode: 'IN-HD-97',
    startOn: '2024-11-06',
    party: 'Democratic',
  },
];

/** One inserted member of the synthetic Statehouse roster. */
export interface RosterMember {
  readonly legislatorId: string;
  readonly termId: string;
  readonly slug: string;
  readonly displayName: string;
}

/** The inserted members of the synthetic Statehouse roster, by key. */
export type StatehouseRoster = ReadonlyMap<StatehouseRosterKey, RosterMember>;

/**
 * Five synthetic legislators with open terms in the Statehouse's districts (IN-CD-07, two in
 * IN-US-SEN, IN-SD-46, IN-HD-97), all current on 2026-09-27. `except` leaves seats empty.
 */
export async function insertStatehouseRoster(
  db: DatabaseExecutor,
  options: { readonly except?: ReadonlyArray<StatehouseRosterKey> } = {},
): Promise<StatehouseRoster> {
  const members = new Map<StatehouseRosterKey, RosterMember>();
  for (const entry of STATEHOUSE_ROSTER) {
    if (options.except?.includes(entry.key) === true) {
      continue;
    }
    const legislatorId = await insertTestLegislator(db, {
      slug: entry.slug,
      displayName: entry.displayName,
      level: entry.level,
      party: entry.party,
    });
    const termId = await insertTestTerm(db, {
      legislatorId,
      districtId: await findDistrictId(db, entry.districtCode),
      chamber: entry.chamber,
      startOn: entry.startOn,
    });
    members.set(entry.key, {
      legislatorId,
      termId,
      slug: entry.slug,
      displayName: entry.displayName,
    });
  }
  return members;
}

/** The roster member for `key`; throws if that seat was left empty. */
export function rosterMember(roster: StatehouseRoster, key: StatehouseRosterKey): RosterMember {
  const member = roster.get(key);
  if (member === undefined) {
    throw new Error(`The roster has no ${key}`);
  }
  return member;
}

/** Row count and a digest of every row's content, for one table. */
export interface TableSnapshot {
  readonly table: string;
  readonly rowCount: number;
  /** md5 over every row's text form, in a fixed order: changes if any value in the table changes. */
  readonly contentDigest: string;
}

const tableSnapshotRowSchema = z.object({ row_count: z.number(), content_digest: z.string() });

/**
 * Count and content digest of every schema table (`listSchemaTableNames()`). Equal snapshots
 * before and after a call prove it inserted, updated and deleted nothing, anywhere.
 */
export async function snapshotAllTables(
  db: DatabaseExecutor,
): Promise<ReadonlyArray<TableSnapshot>> {
  const snapshots: TableSnapshot[] = [];
  for (const table of listSchemaTableNames().toSorted()) {
    const result = await db.execute(
      sql`select count(*)::int as row_count,
                 coalesce(md5(string_agg(t::text, ',' order by t::text)), '') as content_digest
          from ${sql.identifier(table)} t`,
    );
    const row = tableSnapshotRowSchema.parse(result.rows[0]);
    snapshots.push({ table, rowCount: row.row_count, contentDigest: row.content_digest });
  }
  return snapshots;
}
