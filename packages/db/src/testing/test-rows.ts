/**
 * Integration-test builders: synthetic legislators, terms, bills and their child sets, votes,
 * positions and summaries on top of `seedAll`'s districts and sessions. No real people, so tests
 * cannot go stale when rosters turn over. Rows are marked removed only through the loaders
 * (`replaceChildSet` for child sets, `markRowsRemoved` for terms and votes), never by writing
 * `removed_at` directly. Every optional field defaults to the value the first callers (geo, M1-07)
 * relied on, so adding a field never changes an existing test.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { DatabaseExecutor } from '../client.js';
import { markRowsRemoved } from '../loaders/mark-rows-removed.js';
import { replaceChildSet } from '../loaders/replace-child-set.js';
import type {
  Chamber,
  GovernmentLevel,
  ReviewStatus,
  SourceSystem,
  SummaryGenerator,
  TermDateSource,
  VoteOption,
} from '../schema/enums.js';
import type { BillVersionLink, VoteDocument } from '../schema/json-types.js';
import {
  billActions,
  bills,
  billVersions,
  legislativeSessions,
  sponsorships,
} from '../schema/legislation.js';
import { districts, legislators, terms } from '../schema/people.js';
import { summaries } from '../schema/summaries.js';
import { votePositions, votes } from '../schema/votes.js';
import { INDIANA_DISTRICT_CYCLE } from '../seed/index.js';
import { singleRow } from './rows.js';

/** The source of every synthetic root row unless a test names one. */
const TEST_SOURCE: SourceSystem = 'manual';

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

/** A synthetic legislator. */
export interface TestLegislatorInput {
  readonly slug: string;
  readonly displayName: string;
  readonly level: GovernmentLevel;
  readonly party?: string | null;
  readonly isActive?: boolean;
  /** Default `manual`. */
  readonly source?: SourceSystem;
  /** Default `test:<slug>`. A federal member's is the bioguide id. */
  readonly sourceId?: string;
  readonly givenName?: string | null;
  readonly familyName?: string | null;
  readonly websiteUrl?: string | null;
}

/** Inserts a legislator (default source `manual`); returns its id. */
export async function insertTestLegislator(
  db: DatabaseExecutor,
  input: TestLegislatorInput,
): Promise<string> {
  const inserted = await db
    .insert(legislators)
    .values({
      level: input.level,
      source: input.source ?? TEST_SOURCE,
      sourceId: input.sourceId ?? `test:${input.slug}`,
      slug: input.slug,
      displayName: input.displayName,
      givenName: input.givenName ?? null,
      familyName: input.familyName ?? null,
      party: input.party ?? null,
      websiteUrl: input.websiteUrl ?? null,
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
  /** Who set `startOn` (M2-17); omitted = the column default, 'derived'. */
  readonly startSource?: TermDateSource;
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
      ...(input.startSource === undefined ? {} : { startSource: input.startSource }),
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
  readonly latestActionText?: string | null;
  readonly officialTitle?: string | null;
  readonly sourceUrl?: string | null;
  /** The stored source payload; copy recorded values, never invent them. */
  readonly raw?: unknown;
  /** Default null: known from a listing only (federal detail not fetched yet). */
  readonly detailFetchedAt?: Date | null;
}

/** Inserts a bill from the `manual` source; returns its id. */
export async function insertTestBill(db: DatabaseExecutor, input: TestBillInput): Promise<string> {
  const inserted = await db
    .insert(bills)
    .values({
      level: input.level,
      source: TEST_SOURCE,
      sourceId: `test:${input.slug}`,
      sessionId: input.sessionId,
      chamber: input.chamber,
      billType: input.billType,
      number: input.number,
      identifier: input.identifier,
      slug: input.slug,
      title: input.title,
      officialTitle: input.officialTitle ?? null,
      introducedOn: input.introducedOn ?? null,
      latestActionOn: input.latestActionOn ?? null,
      latestActionText: input.latestActionText ?? null,
      sourceUrl: input.sourceUrl ?? null,
      raw: input.raw ?? null,
      detailFetchedAt: input.detailFetchedAt ?? null,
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
  readonly chamber?: Chamber | null;
  readonly isOriginalCosponsor?: boolean | null;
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
      chamber: entry.chamber ?? null,
      sponsoredOn: entry.sponsoredOn ?? null,
      withdrawnOn: entry.withdrawnOn ?? null,
      isOriginalCosponsor: entry.isOriginalCosponsor ?? null,
    })),
    managedColumns: [],
  });
  return new Map(replacement.rows.map((row) => [row.childKey, row.id]));
}

/** One action in a bill's set. */
export interface TestBillActionInput {
  readonly sourceKey: string;
  readonly sequence: number;
  readonly actedOn: string;
  readonly description: string;
  readonly actedAt?: Date | null;
  readonly chamber?: Chamber | null;
  readonly classification?: ReadonlyArray<string>;
}

/**
 * Makes a bill's live actions exactly `set` through `replaceChildSet`; an action left out of a later
 * call is marked removed. Returns the ids by source key.
 */
export async function replaceTestBillActions(
  db: DatabaseExecutor,
  billId: string,
  set: ReadonlyArray<TestBillActionInput>,
): Promise<ReadonlyMap<string, string>> {
  const replacement = await replaceChildSet(db, {
    table: billActions,
    parentColumn: billActions.billId,
    childKeyColumn: billActions.sourceKey,
    parentId: billId,
    rows: set.map((entry) => ({
      billId,
      sourceKey: entry.sourceKey,
      sequence: entry.sequence,
      actedOn: entry.actedOn,
      actedAt: entry.actedAt ?? null,
      chamber: entry.chamber ?? null,
      description: entry.description,
      classification: [...(entry.classification ?? [])],
    })),
    managedColumns: [],
  });
  return new Map(replacement.rows.map((row) => [row.childKey, row.id]));
}

/** One version in a bill's set. */
export interface TestBillVersionInput {
  readonly sourceKey: string;
  readonly sequence: number;
  readonly name: string;
  readonly publishedOn?: string | null;
  readonly links?: ReadonlyArray<BillVersionLink>;
  readonly textUrl?: string | null;
}

/**
 * Makes a bill's live versions exactly `set` through `replaceChildSet`; a version left out of a
 * later call is marked removed (its summaries stay attached). Returns the ids by source key.
 */
export async function replaceTestBillVersions(
  db: DatabaseExecutor,
  billId: string,
  set: ReadonlyArray<TestBillVersionInput>,
): Promise<ReadonlyMap<string, string>> {
  const replacement = await replaceChildSet(db, {
    table: billVersions,
    parentColumn: billVersions.billId,
    childKeyColumn: billVersions.sourceKey,
    parentId: billId,
    rows: set.map((entry) => ({
      billId,
      sourceKey: entry.sourceKey,
      sequence: entry.sequence,
      name: entry.name,
      publishedOn: entry.publishedOn ?? null,
      links: entry.links ?? [],
      textUrl: entry.textUrl ?? null,
    })),
    managedColumns: [],
  });
  return new Map(replacement.rows.map((row) => [row.childKey, row.id]));
}

/** A synthetic summary of one bill version. At most one current row per version (a unique index). */
export interface TestSummaryInput {
  readonly billVersionId: string;
  readonly generator: SummaryGenerator;
  readonly headline: string;
  readonly bodyMarkdown: string;
  /** Default `{}`; copy recorded values for `crs` and `lsa`. */
  readonly structured?: unknown;
  readonly model?: string | null;
  readonly promptVersion?: string | null;
  readonly isCurrent?: boolean;
  readonly generatedAt?: Date;
  readonly reviewStatus?: ReviewStatus;
  /** Default: a random value, so two rows never collide on the official-text index. */
  readonly inputSha256?: string;
}

/** Inserts a summary; returns its id. */
export async function insertTestSummary(
  db: DatabaseExecutor,
  input: TestSummaryInput,
): Promise<string> {
  const inserted = await db
    .insert(summaries)
    .values({
      billVersionId: input.billVersionId,
      generator: input.generator,
      headline: input.headline,
      bodyMarkdown: input.bodyMarkdown,
      structured: input.structured ?? {},
      model: input.model ?? null,
      promptVersion: input.promptVersion ?? null,
      isCurrent: input.isCurrent ?? true,
      reviewStatus: input.reviewStatus ?? 'auto_approved',
      inputSha256: input.inputSha256 ?? `test:${randomUUID()}`,
      ...(input.generatedAt === undefined ? {} : { generatedAt: input.generatedAt }),
    })
    .returning({ id: summaries.id });
  return singleRow(inserted, `summary of version ${input.billVersionId}`).id;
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
  /** Default `manual`. */
  readonly source?: SourceSystem;
  readonly congressSession?: number | null;
  readonly yesCount?: number;
  readonly noCount?: number;
  readonly presentCount?: number;
  readonly notVotingCount?: number;
  readonly documents?: ReadonlyArray<VoteDocument>;
  /** The stored source payload; copy recorded values, never invent them. */
  readonly raw?: unknown;
  readonly motionKind?: string | null;
  readonly description?: string | null;
  readonly passed?: boolean | null;
  readonly majorityRequirement?: string | null;
  readonly amendmentNumber?: string | null;
  readonly sourceUrl?: string | null;
}

/** Inserts a vote (default source `manual`); returns its id. */
export async function insertTestVote(db: DatabaseExecutor, input: TestVoteInput): Promise<string> {
  const inserted = await db
    .insert(votes)
    .values({
      level: input.level,
      chamber: input.chamber,
      source: input.source ?? TEST_SOURCE,
      sourceId: input.sourceId,
      sessionId: input.sessionId,
      billId: input.billId ?? null,
      votedOn: input.votedOn,
      votedAt: input.votedAt ?? null,
      rollCallNumber: input.rollCallNumber ?? null,
      congressSession: input.congressSession ?? null,
      question: input.question,
      result: input.result,
      motionKind: input.motionKind ?? null,
      description: input.description ?? null,
      passed: input.passed ?? null,
      majorityRequirement: input.majorityRequirement ?? null,
      yesCount: input.yesCount ?? 0,
      noCount: input.noCount ?? 0,
      presentCount: input.presentCount ?? 0,
      notVotingCount: input.notVotingCount ?? 0,
      documents: input.documents ?? [],
      amendmentNumber: input.amendmentNumber ?? null,
      sourceUrl: input.sourceUrl ?? null,
      raw: input.raw ?? null,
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
  /** Default: the option itself. */
  readonly rawOption?: string;
  readonly party?: string | null;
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
      rawOption: entry.rawOption ?? entry.option,
      party: entry.party ?? null,
    })),
    managedColumns: [],
  });
  return new Map(replacement.rows.map((row) => [row.childKey, row.id]));
}
