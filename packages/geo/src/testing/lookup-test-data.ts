/**
 * Integration-test builders: synthetic legislators, terms, bills, sponsorships and votes on top of
 * `seedAll`'s districts and sessions. No real people, so the tests cannot go stale when rosters
 * turn over. Rows are marked removed only through the `@just-us/db` loaders (`replaceChildSet` for
 * child sets, `markRowsRemoved` for terms and votes), never by writing `removed_at` directly.
 */
import {
  bills,
  type Chamber,
  type DatabaseExecutor,
  districts,
  type GovernmentLevel,
  INDIANA_DISTRICT_CYCLE,
  legislativeSessions,
  legislators,
  markRowsRemoved,
  replaceChildSet,
  sponsorships,
  terms,
  type VoteOption,
  votePositions,
  votes,
} from '@just-us/db';
import { listSchemaTableNames, singleRow } from '@just-us/db/testing';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

/** The district id for `code` in `cycle`; throws if it is not seeded. */
export async function findDistrictId(
  db: DatabaseExecutor,
  code: string,
  cycle: string = INDIANA_DISTRICT_CYCLE,
): Promise<string> {
  const rows = await db
    .select({ id: districts.id })
    .from(districts)
    .where(and(eq(districts.code, code), eq(districts.cycle, cycle)));
  return singleRow(rows, `district ${code} (cycle ${cycle})`).id;
}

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

/** A synthetic legislator. */
export interface TestLegislatorInput {
  readonly slug: string;
  readonly displayName: string;
  readonly level: GovernmentLevel;
  readonly party?: string | null;
  readonly isActive?: boolean;
}

/** Inserts a legislator from the `manual` source; returns its id. */
export async function insertTestLegislator(
  db: DatabaseExecutor,
  input: TestLegislatorInput,
): Promise<string> {
  const inserted = await db
    .insert(legislators)
    .values({
      level: input.level,
      source: 'manual',
      sourceId: `test:${input.slug}`,
      slug: input.slug,
      displayName: input.displayName,
      party: input.party ?? null,
      isActive: input.isActive ?? true,
    })
    .returning({ id: legislators.id });
  return singleRow(inserted, `legislator ${input.slug}`).id;
}

/** A synthetic term. `endOn` is the inclusive last day in office. */
export interface TestTermInput {
  readonly legislatorId: string;
  readonly districtId: string;
  readonly chamber: Chamber;
  readonly startOn: string;
  readonly endOn?: string | null;
  readonly party?: string | null;
}

/** Inserts a term; returns its id. */
export async function insertTestTerm(db: DatabaseExecutor, input: TestTermInput): Promise<string> {
  const inserted = await db
    .insert(terms)
    .values({
      legislatorId: input.legislatorId,
      districtId: input.districtId,
      chamber: input.chamber,
      startOn: input.startOn,
      endOn: input.endOn ?? null,
      party: input.party ?? null,
      sourceRef: 'test',
    })
    .returning({ id: terms.id });
  return singleRow(inserted, `term of ${input.legislatorId}`).id;
}

/**
 * Marks one term removed, the way a source correction does (`markRowsRemoved`). The scope names the
 * term's legislator, because `markRowsRemoved` requires a parent (foreign-key) column in every scope.
 */
export async function removeTestTerm(db: DatabaseExecutor, termId: string): Promise<void> {
  // Reads the term whether or not it is already removed: a test helper, like the loaders.
  const { legislatorId } = singleRow(
    await db.select({ legislatorId: terms.legislatorId }).from(terms).where(eq(terms.id, termId)),
    `term ${termId}`,
  );
  await markRowsRemoved(db, {
    table: terms,
    scope: [
      { column: terms.legislatorId, value: legislatorId },
      { column: terms.id, value: termId },
    ],
    keyColumn: terms.id,
    keepKeys: [],
  });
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

/** The id of a session `seedAll` inserted ('119' federal, '2026' state). */
export async function findSessionId(
  db: DatabaseExecutor,
  level: GovernmentLevel,
  identifier: string,
): Promise<string> {
  const rows = await db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, level), eq(legislativeSessions.identifier, identifier)),
    );
  return singleRow(rows, `session ${level} ${identifier}`).id;
}

/** A synthetic bill. */
export interface TestBillInput {
  readonly sessionId: string;
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly billType: string;
  readonly number: number;
  readonly identifier: string;
  readonly slug: string;
  readonly title: string;
  readonly introducedOn?: string | null;
  readonly latestActionOn?: string | null;
}

/** Inserts a bill from the `manual` source; returns its id. */
export async function insertTestBill(db: DatabaseExecutor, input: TestBillInput): Promise<string> {
  const inserted = await db
    .insert(bills)
    .values({
      level: input.level,
      source: 'manual',
      sourceId: `test:${input.slug}`,
      sessionId: input.sessionId,
      chamber: input.chamber,
      billType: input.billType,
      number: input.number,
      identifier: input.identifier,
      slug: input.slug,
      title: input.title,
      introducedOn: input.introducedOn ?? null,
      latestActionOn: input.latestActionOn ?? null,
    })
    .returning({ id: bills.id });
  return singleRow(inserted, `bill ${input.slug}`).id;
}

/** One sponsorship in a bill's set. */
export interface TestSponsorshipInput {
  readonly sourceKey: string;
  readonly legislatorId: string | null;
  readonly sponsorName: string;
  readonly role: string;
  readonly isPrimary: boolean;
  readonly sponsoredOn?: string | null;
  readonly withdrawnOn?: string | null;
}

/**
 * Makes a bill's live sponsorships exactly `set` through `replaceChildSet`, as ingest does: a
 * sponsorship left out of a later call is marked removed. Returns the ids by source key.
 */
export async function replaceTestSponsorships(
  db: DatabaseExecutor,
  billId: string,
  set: ReadonlyArray<TestSponsorshipInput>,
): Promise<ReadonlyMap<string, string>> {
  const replacement = await replaceChildSet(db, {
    table: sponsorships,
    parentColumn: sponsorships.billId,
    childKeyColumn: sponsorships.sourceKey,
    parentId: billId,
    rows: set.map((entry) => ({
      billId,
      sourceKey: entry.sourceKey,
      legislatorId: entry.legislatorId,
      sponsorName: entry.sponsorName,
      role: entry.role,
      isPrimary: entry.isPrimary,
      sponsoredOn: entry.sponsoredOn ?? null,
      withdrawnOn: entry.withdrawnOn ?? null,
    })),
    managedColumns: [],
  });
  return new Map(replacement.rows.map((row) => [row.childKey, row.id]));
}

/** A synthetic roll call. */
export interface TestVoteInput {
  readonly sessionId: string;
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly sourceId: string;
  readonly votedOn: string;
  readonly question: string;
  readonly result: string;
  readonly billId?: string | null;
  readonly votedAt?: Date | null;
  readonly rollCallNumber?: number | null;
}

/** Inserts a vote from the `manual` source; returns its id. */
export async function insertTestVote(db: DatabaseExecutor, input: TestVoteInput): Promise<string> {
  const inserted = await db
    .insert(votes)
    .values({
      level: input.level,
      chamber: input.chamber,
      source: 'manual',
      sourceId: input.sourceId,
      sessionId: input.sessionId,
      billId: input.billId ?? null,
      votedOn: input.votedOn,
      votedAt: input.votedAt ?? null,
      rollCallNumber: input.rollCallNumber ?? null,
      question: input.question,
      result: input.result,
    })
    .returning({ id: votes.id });
  return singleRow(inserted, `vote ${input.sourceId}`).id;
}

/**
 * Marks a vote removed, the way a vanished Indiana vote event is (`markRowsRemoved`). The scope
 * names the vote's session, because `markRowsRemoved` requires a parent (foreign-key) column in
 * every scope.
 */
export async function removeTestVote(db: DatabaseExecutor, voteId: string): Promise<void> {
  // Reads the vote whether or not it is already removed: a test helper, like the loaders.
  const { sessionId } = singleRow(
    await db.select({ sessionId: votes.sessionId }).from(votes).where(eq(votes.id, voteId)),
    `vote ${voteId}`,
  );
  await markRowsRemoved(db, {
    table: votes,
    scope: [
      { column: votes.sessionId, value: sessionId },
      { column: votes.id, value: voteId },
    ],
    keyColumn: votes.id,
    keepKeys: [],
  });
}

/** One position in a vote's set. */
export interface TestVotePositionInput {
  readonly voterKey: string;
  readonly voterName: string;
  readonly legislatorId: string | null;
  readonly option: VoteOption;
}

/**
 * Makes a vote's live positions exactly `set` through `replaceChildSet`; a position left out of a
 * later call is marked removed. Returns the ids by voter key.
 */
export async function replaceTestVotePositions(
  db: DatabaseExecutor,
  voteId: string,
  set: ReadonlyArray<TestVotePositionInput>,
): Promise<ReadonlyMap<string, string>> {
  const replacement = await replaceChildSet(db, {
    table: votePositions,
    parentColumn: votePositions.voteId,
    childKeyColumn: votePositions.voterKey,
    parentId: voteId,
    rows: set.map((entry) => ({
      voteId,
      voterKey: entry.voterKey,
      voterName: entry.voterName,
      legislatorId: entry.legislatorId,
      option: entry.option,
      rawOption: entry.option,
    })),
    managedColumns: [],
  });
  return new Map(replacement.rows.map((row) => [row.childKey, row.id]));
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
