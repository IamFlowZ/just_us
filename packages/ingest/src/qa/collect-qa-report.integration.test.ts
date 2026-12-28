/**
 * `collectQaReport` over a seeded scenario: one read-only snapshot, live rows under live parents only,
 * removed rows read on purpose where QA counts them, and nothing written (deletes forbidden, and the
 * transaction is read only).
 */
import {
  bills,
  billVersions,
  type Chamber,
  districts,
  type IngestRunCounts,
  ingestRuns,
  legislativeSessions,
  legislatorIdentifiers,
  legislators,
  seedAll,
  sponsorships,
  summaries,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { withDeletesForbidden } from '@just-us/db/testing';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import type { OpenStatesBillDto } from '../indiana/client/dtos.js';
import { loadBillBundle } from '../indiana/load/load-bill-bundle.js';
import { bundleOf, readSession2026Id } from '../indiana/test-support/bill-bundles.js';
import { recordedBills } from '../indiana/test-support/recorded-fixtures.js';
import { collectQaReport } from './collect-qa-report.js';
import type { QaCheckId, QaReport } from './qa-report.js';

const database = useIsolatedTestDatabase();
/** 1 Oct 2026, 12:00 Indiana time. */
const NOW = Date.parse('2026-10-01T16:00:00Z');
const CLOCK = { now: (): number => NOW };
const ALL_TABLES = [
  'bill_actions',
  'bill_versions',
  'bills',
  'legislator_identifiers',
  'legislators',
  'sponsorships',
  'terms',
  'vote_positions',
  'votes',
  'ingest_runs',
];

async function sessionId(level: 'federal' | 'state', identifier: string): Promise<string> {
  const [row] = await database.db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, level), eq(legislativeSessions.identifier, identifier)),
    );
  if (row === undefined) {
    throw new Error(`no session ${level} ${identifier}`);
  }
  return row.id;
}

async function districtId(code: string): Promise<string> {
  const [row] = await database.db
    .select({ id: districts.id })
    .from(districts)
    .where(eq(districts.code, code));
  if (row === undefined) {
    throw new Error(`no district ${code}`);
  }
  return row.id;
}

async function legislator(input: {
  readonly source: 'openstates' | 'congress_gov';
  readonly sourceId: string;
  readonly name: string;
  readonly raw?: unknown;
}): Promise<string> {
  const [row] = await database.db
    .insert(legislators)
    .values({
      level: input.source === 'openstates' ? 'state' : 'federal',
      source: input.source,
      sourceId: input.sourceId,
      slug: input.sourceId.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-'),
      displayName: input.name,
      raw: input.raw ?? null,
    })
    .returning({ id: legislators.id });
  if (row === undefined) {
    throw new Error('no legislator row');
  }
  return row.id;
}

async function term(input: {
  readonly legislatorId: string;
  readonly district: string;
  readonly chamber: Chamber;
  readonly startOn: string;
  readonly endOn?: string;
  readonly sourceRef: string;
}): Promise<void> {
  await database.db.insert(terms).values({
    legislatorId: input.legislatorId,
    districtId: await districtId(input.district),
    chamber: input.chamber,
    startOn: input.startOn,
    endOn: input.endOn ?? null,
    sourceRef: input.sourceRef,
  });
}

async function vote(input: {
  readonly source: 'openstates' | 'congress_gov' | 'senate_gov';
  readonly sourceId: string;
  readonly chamber: Chamber;
  readonly sessionId: string;
  readonly billId?: string | null;
  readonly congressSession?: number;
  readonly motionKind?: string;
  readonly yes?: number;
  readonly no?: number;
  readonly removed?: boolean;
  readonly sourceUpdatedAt?: Date | null;
}): Promise<string> {
  const [row] = await database.db
    .insert(votes)
    .values({
      level: input.source === 'openstates' ? 'state' : 'federal',
      chamber: input.chamber,
      source: input.source,
      sourceId: input.sourceId,
      sessionId: input.sessionId,
      billId: input.billId ?? null,
      congressSession: input.congressSession ?? null,
      votedOn: '2026-02-10',
      question: `Question of ${input.sourceId}`,
      motionKind: input.motionKind ?? null,
      result: 'Passed',
      yesCount: input.yes ?? 0,
      noCount: input.no ?? 0,
      sourceUpdatedAt: input.sourceUpdatedAt ?? null,
      removedAt: input.removed === true ? new Date(NOW - 86_400_000) : null,
    })
    .returning({ id: votes.id });
  if (row === undefined) {
    throw new Error('no vote row');
  }
  return row.id;
}

async function position(input: {
  readonly voteId: string;
  readonly voterKey: string;
  readonly voterName: string;
  readonly legislatorId: string | null;
  readonly removed?: boolean;
}): Promise<void> {
  await database.db.insert(votePositions).values({
    voteId: input.voteId,
    voterKey: input.voterKey,
    voterName: input.voterName,
    legislatorId: input.legislatorId,
    option: 'yes',
    rawOption: 'yes',
    removedAt: input.removed === true ? new Date(NOW - 86_400_000) : null,
  });
}

async function bill(input: {
  readonly source: 'openstates' | 'congress_gov';
  readonly sourceId: string;
  readonly sessionId: string;
  readonly billType: string;
  readonly hydrated: boolean;
}): Promise<string> {
  const [row] = await database.db
    .insert(bills)
    .values({
      level: input.source === 'openstates' ? 'state' : 'federal',
      source: input.source,
      sourceId: input.sourceId,
      sessionId: input.sessionId,
      chamber: 'house',
      billType: input.billType,
      number: 1,
      identifier: input.sourceId,
      slug: input.sourceId.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase(),
      title: input.sourceId,
      detailFetchedAt: input.hydrated ? new Date(NOW - 3_600_000) : null,
      sourceUpdatedAt: new Date('2026-09-30T12:00:00Z'),
    })
    .returning({ id: bills.id });
  if (row === undefined) {
    throw new Error('no bill row');
  }
  return row.id;
}

interface Scenario {
  readonly huston: string;
  readonly speakerTwo: string;
}

/** The Indiana half: roster, a bill, three votes (one removed), Speaker credits, a conflict. */
async function seedIndiana(): Promise<Scenario> {
  const state2026 = await sessionId('state', '2026');
  const alpha = await legislator({
    source: 'openstates',
    sourceId: 'ocd-person/a',
    name: 'Ann Alpha',
  });
  const beta = await legislator({
    source: 'openstates',
    sourceId: 'ocd-person/b',
    name: 'Bob Beta',
  });
  // Claims Bob Beta's person id as a merged id: a person-id conflict the directory drops.
  const gamma = await legislator({
    source: 'openstates',
    sourceId: 'ocd-person/c',
    name: 'Cal Gamma',
    raw: { other_identifiers: [{ scheme: 'openstates', identifier: 'ocd-person/b' }] },
  });
  const huston = await legislator({
    source: 'openstates',
    sourceId: 'ocd-person/h',
    name: 'Todd Huston',
  });
  const speakerTwo = await legislator({
    source: 'openstates',
    sourceId: 'ocd-person/s',
    name: 'Pro Tem',
  });
  const former = await legislator({
    source: 'openstates',
    sourceId: 'ocd-person/f',
    name: 'Fay Former',
  });
  await term({
    legislatorId: alpha,
    district: 'IN-HD-01',
    chamber: 'house',
    startOn: '2024-11-06',
    sourceRef: 'openstates:current_role',
  });
  await term({
    legislatorId: beta,
    district: 'IN-HD-02',
    chamber: 'house',
    startOn: '2024-11-06',
    sourceRef: 'openstates:current_role',
  });
  await term({
    legislatorId: gamma,
    district: 'IN-HD-02',
    chamber: 'house',
    startOn: '2024-11-06',
    sourceRef: 'openstates:current_role',
  });
  await term({
    legislatorId: huston,
    district: 'IN-HD-37',
    chamber: 'house',
    startOn: '2024-11-06',
    sourceRef: 'openstates:current_role',
  });
  await term({
    legislatorId: former,
    district: 'IN-SD-01',
    chamber: 'senate',
    startOn: '2022-11-09',
    endOn: '2025-11-05',
    sourceRef: 'openstates:current_role',
  });
  // A bioguide id on a state legislator.
  await database.db
    .insert(legislatorIdentifiers)
    .values({ legislatorId: alpha, scheme: 'bioguide', value: 'Z000001' });

  const hb1 = await bill({
    source: 'openstates',
    sourceId: 'ocd-bill/1',
    sessionId: state2026,
    billType: 'hb',
    hydrated: true,
  });
  await database.db.insert(sponsorships).values([
    {
      billId: hb1,
      legislatorId: alpha,
      sponsorName: 'Alpha',
      role: 'author',
      isPrimary: true,
      sourceKey: 'author:alpha',
    },
    {
      billId: hb1,
      legislatorId: null,
      sponsorName: 'Unknown Sponsor',
      role: 'coauthor',
      isPrimary: false,
      sourceKey: 'coauthor:unknown',
    },
  ]);
  // A re-keyed sponsorship: the old key stays removed beside the live row for the same person and role.
  await database.db.insert(sponsorships).values({
    billId: hb1,
    legislatorId: alpha,
    sponsorName: 'Alpha',
    role: 'author',
    isPrimary: true,
    sourceKey: 'author:alpha:old-key',
    removedAt: new Date(NOW - 86_400_000),
  });
  const withPositions = await vote({
    source: 'openstates',
    sourceId: 'in:2026:house:rc:1',
    chamber: 'house',
    sessionId: state2026,
    billId: hb1,
    motionKind: 'passage',
    yes: 4,
  });
  await position({
    voteId: withPositions,
    voterKey: 'ocd-person/a',
    voterName: 'Alpha',
    legislatorId: alpha,
  });
  await position({
    voteId: withPositions,
    voterKey: 'name:walker g',
    voterName: 'Walker G',
    legislatorId: null,
  });
  await position({
    voteId: withPositions,
    voterKey: 'ocd-person/h',
    voterName: 'Mr. Speaker',
    legislatorId: huston,
  });
  // A name-keyed row superseded by the person-keyed one (a one-time re-key).
  await position({
    voteId: withPositions,
    voterKey: 'name:alpha',
    voterName: 'Alpha',
    legislatorId: alpha,
    removed: true,
  });
  const speakerVote = await vote({
    source: 'openstates',
    sourceId: 'in:2026:house:rc:2',
    chamber: 'house',
    sessionId: state2026,
    billId: hb1,
    yes: 1,
  });
  await position({
    voteId: speakerVote,
    voterKey: 'ocd-person/s',
    voterName: 'Mr. Speaker',
    legislatorId: speakerTwo,
  });
  await vote({
    source: 'openstates',
    sourceId: 'in:2026:house:rc:3',
    chamber: 'house',
    sessionId: state2026,
    billId: hb1,
  });
  // A re-keyed vote: the hash-keyed row stays removed beside the live roll-call row.
  await database.db.insert(votes).values({
    level: 'state',
    chamber: 'house',
    source: 'openstates',
    sourceId: 'in:2026:house:hash:0f1e2d',
    sessionId: state2026,
    billId: hb1,
    votedOn: '2026-02-10',
    question: 'Question of in:2026:house:rc:1',
    result: 'Passed',
    removedAt: new Date(NOW - 86_400_000),
  });
  // A removed vote: its live positions are hidden, and its unresolved one is never listed.
  const removedVote = await vote({
    source: 'openstates',
    sourceId: 'in:2026:house:rc:4',
    chamber: 'house',
    sessionId: state2026,
    billId: hb1,
    removed: true,
  });
  await position({
    voteId: removedVote,
    voterKey: 'name:ghost',
    voterName: 'Ghost',
    legislatorId: null,
  });
  await position({
    voteId: removedVote,
    voterKey: 'ocd-person/a',
    voterName: 'Alpha',
    legislatorId: alpha,
  });
  return { huston, speakerTwo };
}

/** The federal half: two senators (one without lis), a House member, a Senate nomination vote, a Clerk-sourced House vote, a partial bill. */
async function seedFederal(): Promise<void> {
  const congress119 = await sessionId('federal', '119');
  const young = await legislator({
    source: 'congress_gov',
    sourceId: 'Y000064',
    name: 'Todd Young',
  });
  const banks = await legislator({
    source: 'congress_gov',
    sourceId: 'B001299',
    name: 'Jim Banks',
  });
  const baird = await legislator({
    source: 'congress_gov',
    sourceId: 'B001307',
    name: 'James R. Baird',
  });
  await database.db.insert(legislatorIdentifiers).values([
    { legislatorId: young, scheme: 'bioguide', value: 'Y000064' },
    { legislatorId: banks, scheme: 'bioguide', value: 'B001299' },
    { legislatorId: banks, scheme: 'lis', value: 'S429' },
    { legislatorId: baird, scheme: 'bioguide', value: 'B001307' },
  ]);
  await term({
    legislatorId: young,
    district: 'IN-US-SEN',
    chamber: 'senate',
    startOn: '2023-01-03',
    sourceRef: 'congress:119',
  });
  await term({
    legislatorId: banks,
    district: 'IN-US-SEN',
    chamber: 'senate',
    startOn: '2025-01-03',
    sourceRef: 'congress:119',
  });
  await term({
    legislatorId: baird,
    district: 'IN-CD-04',
    chamber: 'house',
    startOn: '2025-01-03',
    sourceRef: 'congress:119',
  });
  const nomination = await vote({
    source: 'senate_gov',
    sourceId: '119-2-00241',
    chamber: 'senate',
    sessionId: congress119,
    congressSession: 2,
    motionKind: 'nomination',
    yes: 51,
    no: 47,
    sourceUpdatedAt: new Date('2026-09-24T19:00:00Z'),
  });
  await position({
    voteId: nomination,
    voterKey: 'S429',
    voterName: 'Banks (R-IN)',
    legislatorId: banks,
  });
  await position({
    voteId: nomination,
    voterKey: 'S391',
    voterName: 'Young (R-IN)',
    legislatorId: young,
  });
  const cloture = await vote({
    source: 'senate_gov',
    sourceId: '119-2-00242',
    chamber: 'senate',
    sessionId: congress119,
    congressSession: 2,
    motionKind: 'cloture',
    yes: 60,
    no: 38,
    sourceUpdatedAt: new Date('2026-09-24T18:00:00Z'),
  });
  await position({
    voteId: cloture,
    voterKey: 'S429',
    voterName: 'Banks (R-IN)',
    legislatorId: banks,
  });
  const clerk = await vote({
    source: 'congress_gov',
    sourceId: '119-2-300',
    chamber: 'house',
    sessionId: congress119,
    congressSession: 2,
    yes: 200,
    no: 100,
    sourceUpdatedAt: null,
  });
  await position({ voteId: clerk, voterKey: 'B001307', voterName: 'Baird', legislatorId: baird });
  const partial = await bill({
    source: 'congress_gov',
    sourceId: '119-hr-5103',
    sessionId: congress119,
    billType: 'hr',
    hydrated: false,
  });
  await database.db.insert(sponsorships).values({
    billId: partial,
    legislatorId: baird,
    sponsorName: 'Baird',
    role: 'cosponsor',
    isPrimary: false,
    sourceKey: 'cosponsor:B001307:2026-06-30',
  });
  const hydrated = await bill({
    source: 'congress_gov',
    sourceId: '119-hr-9535',
    sessionId: congress119,
    billType: 'hr',
    hydrated: true,
  });
  await database.db
    .insert(billVersions)
    .values({ billId: hydrated, sequence: 1, sourceKey: 'ih', name: 'Introduced in House' });
}

/**
 * Stored counts carry keys the base IngestRunCounts interface does not declare (votesMoved,
 * failedByKind); this asserts the jsonb shape the ingest steps actually write.
 */
function storedCounts(counts: Readonly<Record<string, unknown>>): IngestRunCounts {
  return counts as IngestRunCounts;
}

async function seedRuns(): Promise<void> {
  const at = (iso: string): Date => new Date(iso);
  await database.db.insert(ingestRuns).values([
    {
      source: 'openstates',
      scope: 'indiana:sessions',
      status: 'succeeded',
      startedAt: at('2026-10-01T10:00:00Z'),
      sourceModifiedAt: at('2026-10-01T08:18:12.085Z'),
    },
    {
      source: 'openstates',
      scope: 'indiana:bills:2026',
      status: 'succeeded',
      startedAt: at('2026-09-30T10:00:00Z'),
      watermark: at('2026-09-30T09:00:00Z'),
      counts: storedCounts({ votesMoved: 1 }),
    },
    {
      source: 'openstates',
      scope: 'indiana:bills:2026',
      status: 'succeeded',
      startedAt: at('2026-10-01T10:00:00Z'),
      since: at('2026-09-29T09:00:00Z'),
      watermark: at('2026-10-01T09:00:00Z'),
      counts: storedCounts({ fetched: 3, failed: 1, failedByKind: { 'load-conflict': 1 } }),
    },
    {
      source: 'senate_gov',
      scope: 'senate:votes:119-2',
      status: 'succeeded',
      startedAt: at('2026-10-01T11:00:00Z'),
      watermark: at('2026-09-24T19:16:59Z'),
      sourceModifiedAt: at('2026-09-24T19:16:59Z'),
    },
    {
      source: 'congress_gov',
      scope: 'federal:bills:119',
      status: 'running',
      startedAt: at('2026-10-01T09:00:00Z'),
    },
    {
      source: 'senate_gov',
      scope: 'federal:identifiers',
      status: 'succeeded',
      startedAt: at('2026-10-01T11:00:00Z'),
      counts: { failed: 2 },
    },
  ]);
}

async function collect(): Promise<QaReport> {
  let report: QaReport | undefined;
  await withDeletesForbidden(database.pool, ALL_TABLES, async () => {
    report = await collectQaReport({ db: database.db, clock: CLOCK });
  });
  if (report === undefined) {
    throw new Error('no report');
  }
  return report;
}

function statusOf(report: QaReport, id: QaCheckId): string | undefined {
  return report.checks.find((qaCheck) => qaCheck.id === id)?.status;
}

describe('collectQaReport', () => {
  let scenario: Scenario;

  beforeEach(async () => {
    await seedAll(database.db);
    scenario = await seedIndiana();
    await seedFederal();
    await seedRuns();
  });

  it('counts tables live, removed and hidden under a removed parent, with digests', async () => {
    const report = await collect();
    const table = (name: string) => report.tables.find((entry) => entry.table === name);
    expect(table('vote_positions')).toMatchObject({
      total: 11,
      removed: 1,
      hiddenUnderRemovedParent: 2,
      live: 8,
    });
    expect(table('votes')).toMatchObject({
      total: 8,
      removed: 2,
      hiddenUnderRemovedParent: null,
      live: 6,
    });
    expect(table('sponsorships')).toMatchObject({ total: 4, removed: 1, live: 3 });
    expect(table('bills')).toMatchObject({
      total: 3,
      removed: null,
      hiddenUnderRemovedParent: null,
      live: 3,
    });
    expect(table('summaries')).toMatchObject({ total: 0, hiddenUnderRemovedParent: 0 });
    expect(table('districts')?.digest).toMatch(/^[0-9a-f]{32}$/);
    expect(report.tables.map((entry) => entry.table)).toEqual(
      report.tables.map((entry) => entry.table).toSorted(),
    );
    // A second snapshot of unchanged data has the same digests.
    expect((await collect()).tables).toEqual(report.tables);
  });

  it('reads the roster on the Indiana-local date: a vacancy, an overfull district, the federal delegation', async () => {
    const report = await collect();
    expect(report.roster.indianaDate).toBe('2026-10-01');
    const house = report.roster.indiana.find((seats) => seats.chamber === 'house');
    expect(house).toMatchObject({ seats: 100, filled: 3, overfullDistricts: ['IN-HD-02'] });
    expect(house?.vacantDistricts).toHaveLength(97);
    // Fay Former's term ended 2025-11-05: IN-SD-01 is vacant today.
    expect(report.roster.indiana.find((seats) => seats.chamber === 'senate')).toMatchObject({
      seats: 50,
      filled: 0,
    });
    expect(report.roster.federal).toEqual({
      congress: 119,
      members: [
        { name: 'James R. Baird', chamber: 'house', bioguide: 'B001307', lis: null },
        { name: 'Jim Banks', chamber: 'senate', bioguide: 'B001299', lis: 'S429' },
        { name: 'Todd Young', chamber: 'senate', bioguide: 'Y000064', lis: null },
      ],
    });
    expect(statusOf(report, 'indiana-roster')).toBe('fail');
    expect(statusOf(report, 'federal-delegation')).toBe('warn');
  });

  it('lists unresolved names from live rows under live parents only', async () => {
    const report = await collect();
    expect(report.unresolved.voters).toEqual([
      {
        source: 'openstates',
        session: '2026',
        chamber: 'house',
        name: 'Walker G',
        rows: 1,
        parents: 1,
      },
    ]);
    expect(report.unresolved.sponsors).toEqual([
      {
        source: 'openstates',
        session: '2026',
        chamber: null,
        name: 'Unknown Sponsor',
        rows: 1,
        parents: 1,
      },
    ]);
    expect(report.unresolved.rates).toEqual([
      { level: 'federal', kind: 'positions', unresolved: 0, total: 4 },
      { level: 'federal', kind: 'sponsorships', unresolved: 0, total: 1 },
      { level: 'state', kind: 'positions', unresolved: 1, total: 4 },
      { level: 'state', kind: 'sponsorships', unresolved: 1, total: 2 },
    ]);
  });

  it('groups votes: without positions, without bills by motion kind, Clerk-sourced, low tallies, delegation mismatches', async () => {
    const report = await collect();
    const group = (source: string, chamber: Chamber) =>
      report.votes.find((entry) => entry.source === source && entry.chamber === chamber);
    expect(group('openstates', 'house')).toMatchObject({
      votes: 3,
      removedVotes: 2,
      positions: 4,
      unresolvedPositions: 1,
      votesWithoutPositions: 1,
      examples: { withoutPositions: ['in:2026:house:rc:3'] },
    });
    // 119-2-00242 has Banks's position only while both senators are seated: a delegation mismatch.
    expect(group('senate_gov', 'senate')).toMatchObject({
      congressSession: 2,
      votes: 2,
      withoutBill: 2,
      withoutBillByMotionKind: { cloture: 1, nomination: 1 },
      positions: 3,
      positionCountMismatches: 1,
      latestSourceUpdate: '2026-09-24T19:00:00.000Z',
      examples: { positionCountMismatches: ['119-2-00242'] },
    });
    expect(group('congress_gov', 'house')).toMatchObject({
      withoutBillByMotionKind: { '(none)': 1 },
      clerkSourced: 1,
      implausibleTallies: 1,
      positionCountMismatches: 0,
    });
    expect(statusOf(report, 'indiana-votes-have-positions')).toBe('fail');
    expect(statusOf(report, 'votes-without-bills')).toBe('pass');
    expect(statusOf(report, 'house-vote-tallies')).toBe('warn');
    expect(statusOf(report, 'federal-delegation-positions')).toBe('fail');
  });

  it('lists every legislator credited as Speaker in a session and chamber', async () => {
    const report = await collect();
    expect(report.presidingOfficer).toEqual([
      {
        session: '2026',
        chamber: 'house',
        positions: 2,
        unresolved: 0,
        legislators: [
          { legislatorId: scenario.speakerTwo, name: 'Pro Tem', votes: 1 },
          { legislatorId: scenario.huston, name: 'Todd Huston', votes: 1 },
        ],
      },
    ]);
    expect(statusOf(report, 'presiding-officer')).toBe('warn');
  });

  it('splits removals into superseded re-keys and vanished rows, and reads bills and identity', async () => {
    const report = await collect();
    expect(report.removals.find((entry) => entry.table === 'vote_positions')).toEqual({
      table: 'vote_positions',
      removed: 1,
      superseded: 1,
      vanished: 0,
    });
    // The hash-keyed vote is superseded by the live roll-call vote; rc:4 vanished upstream.
    expect(report.removals.find((entry) => entry.table === 'votes')).toEqual({
      table: 'votes',
      removed: 2,
      superseded: 1,
      vanished: 1,
    });
    expect(report.removals.find((entry) => entry.table === 'sponsorships')).toEqual({
      table: 'sponsorships',
      removed: 1,
      superseded: 1,
      vanished: 0,
    });
    expect(report.removals.find((entry) => entry.table === 'terms')).toEqual({
      table: 'terms',
      removed: 0,
      superseded: 0,
      vanished: 0,
    });
    expect(report.bills).toEqual([
      expect.objectContaining({
        level: 'federal',
        billType: 'hr',
        bills: 2,
        partial: 1,
        withoutLiveVersions: 0,
        withTrackedSponsorship: 1,
        partialLinked: 1,
      }),
      expect.objectContaining({
        level: 'state',
        billType: 'hb',
        bills: 1,
        partial: 0,
        withoutLiveVersions: 1,
        voteLinked: 1,
      }),
    ]);
    expect(report.identity).toEqual({
      indianaPersonIdConflicts: [
        { personId: 'ocd-person/b', legislators: ['Bob Beta', 'Cal Gamma'] },
      ],
      federalMissingIdentifiers: [{ name: 'Todd Young', chamber: 'senate', missing: ['lis'] }],
      federalIdentifiersOnStateLegislators: [
        { name: 'Ann Alpha', scheme: 'bioguide', value: 'Z000001' },
      ],
      crosswalk: { lastRunAt: '2026-10-01T11:00:00.000Z', status: 'succeeded', conflicts: 2 },
    });
    expect(statusOf(report, 'identifier-conflicts')).toBe('fail');
    expect(statusOf(report, 'federal-partial-bills')).toBe('warn');
  });

  it('summarises ingest runs per scope with the store semantics and the latest update seen', async () => {
    const report = await collect();
    const scope = (name: string) => report.runs.find((entry) => entry.scope === name);
    expect(scope('indiana:bills:2026')).toMatchObject({
      latest: { status: 'succeeded', counts: { failed: 1, failedByKind: { 'load-conflict': 1 } } },
      watermark: '2026-10-01T09:00:00.000Z',
      lastFullPassAt: '2026-09-30T10:00:00.000Z',
      latestSourceUpdateSeen: '2026-09-30T12:00:00.000Z',
      votesMovedTotal: 1,
    });
    expect(scope('indiana:sessions')).toMatchObject({
      sourceModifiedAt: '2026-10-01T08:18:12.085Z',
      latestSourceUpdateSeen: '2026-10-01T08:18:12.085Z',
    });
    expect(scope('senate:votes:119-2')).toMatchObject({
      sourceModifiedAt: '2026-09-24T19:16:59.000Z',
      latestSourceUpdateSeen: '2026-09-24T19:00:00.000Z',
    });
    // Started 7 h before the report: stale.
    expect(scope('federal:bills:119')).toMatchObject({
      latest: { status: 'running' },
      staleRunning: 1,
    });
    expect(statusOf(report, 'no-stale-running-runs')).toBe('warn');
    expect(statusOf(report, 'failed-items')).toBe('warn');
    expect(statusOf(report, 'indiana-votes-moved')).toBe('warn');
    expect(report.runs.map((entry) => [entry.source, entry.scope])).toEqual(
      report.runs
        .map((entry) => [entry.source, entry.scope])
        .toSorted((left, right) => (JSON.stringify(left) < JSON.stringify(right) ? -1 : 1)),
    );
  });
});

describe('collectQaReport: expired watermark holds stay on record (M1-12 AC10)', () => {
  const SCOPE = 'house:votes:119-2';
  const at = (iso: string): Date => new Date(iso);

  async function insertRun(
    startedAt: string,
    since: string | null,
    counts: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    await database.db.insert(ingestRuns).values({
      source: 'congress_gov',
      scope: SCOPE,
      status: 'succeeded',
      startedAt: at(startedAt),
      since: since === null ? null : at(since),
      watermark: at(startedAt),
      counts: storedCounts(counts),
    });
  }

  it('an expiry, a clean incremental run, then a covering full pass: warn, warn, pass', async () => {
    await insertRun('2026-09-27T12:00:00Z', '2026-09-25T00:00:00Z', {
      failed: 1,
      holdsExpired: 1,
      holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z',
    });
    const afterExpiry = await collect();
    expect(statusOf(afterExpiry, 'expired-watermark-holds')).toBe('warn');

    // Before M1-12 the clean run hid the failure: QA read only the latest run.
    await insertRun('2026-09-28T12:00:00Z', '2026-09-26T00:00:00Z');
    const afterClean = await collect();
    const scope = afterClean.runs.find((entry) => entry.scope === SCOPE);
    expect(scope?.latest.counts.holdsExpired).toBe(0);
    expect(scope?.unresolvedExpiredHolds).toEqual({
      count: 1,
      oldestAt: '2026-09-20T04:00:00.000Z',
    });
    const check = afterClean.checks.find((entry) => entry.id === 'expired-watermark-holds');
    expect(check).toMatchObject({ status: 'warn' });
    expect(check?.observed).toContain(`${SCOPE}: 1 since 2026-09-20`);

    await insertRun('2026-09-30T12:00:00Z', null);
    const afterFullPass = await collect();
    expect(statusOf(afterFullPass, 'expired-watermark-holds')).toBe('pass');
  });
});

describe('collectQaReport on an empty database', () => {
  it('leaves page-view folds out: a failed one adds no run row and changes no check (M2-25)', async () => {
    const before = await collectQaReport({ db: database.db, clock: CLOCK });
    await database.db.insert(ingestRuns).values({
      source: 'access_log',
      scope: 'page_views:2026-09-30',
      status: 'failed',
      startedAt: new Date('2026-10-01T00:20:00.000Z'),
      finishedAt: new Date('2026-10-01T00:20:05.000Z'),
      error: 'INGEST_ACCESS_LOG_FORMAT: test',
    });
    const after = await collectQaReport({ db: database.db, clock: CLOCK });
    expect(after.runs).toEqual(before.runs);
    expect(after.checks).toEqual(before.checks);
  });

  it('reports zero counts and the seeded sessions without failing on missing rows', async () => {
    const report = await collectQaReport({ db: database.db, clock: CLOCK });
    expect(report.tables.every((table) => table.total === 0)).toBe(true);
    expect(report.runs).toEqual([]);
    expect(report.votes).toEqual([]);
    expect(report.roster.indiana.map((seats) => seats.seats)).toEqual([0, 0]);
    expect(statusOf(report, 'latest-runs-succeeded')).toBe('pass');
  });
});

describe('collectQaReport: LSA digest coverage and summary provenance (M2-11)', () => {
  /** Every recorded Indiana bill once: 16 with a digest, SB 40 ("None", a vehicle bill), HR 15 (none). */
  function everyRecordedBill(): readonly OpenStatesBillDto[] {
    const byId = new Map<string, OpenStatesBillDto>();
    for (const page of [
      'identifiers',
      'updated-since',
      'action-since',
      'session-1',
      'session-2',
      'digest-edges',
    ] as const) {
      for (const bill of recordedBills(page)) {
        byId.set(bill.id, bill);
      }
    }
    return [...byId.values()];
  }

  async function loadEveryRecordedBill(): Promise<void> {
    const session = await readSession2026Id(database.db);
    for (const bill of everyRecordedBill()) {
      await loadBillBundle(database.db, bundleOf(bill, session), null);
    }
  }

  async function lsaRowOf(identifier: string): Promise<{ id: string; versionId: string }> {
    const [row] = await database.db
      .select({ id: summaries.id, versionId: billVersions.id })
      .from(summaries)
      .innerJoin(billVersions, eq(billVersions.id, summaries.billVersionId))
      .innerJoin(bills, eq(bills.id, billVersions.billId))
      .where(and(eq(bills.identifier, identifier), eq(summaries.isCurrent, true)));
    if (row === undefined) {
      throw new Error(`no current digest for ${identifier}`);
    }
    return row;
  }

  beforeEach(async () => {
    await seedAll(database.db);
    await loadEveryRecordedBill();
  });

  async function collectWithoutWrites(): Promise<QaReport> {
    return withDeletesForbidden(database.pool, [...ALL_TABLES, 'summaries'], () =>
      collectQaReport({ db: database.db, clock: CLOCK }),
    );
  }

  it('passes on the loaded fixtures: 14 of 15 bills (SB 40 is a vehicle bill), 2 of 3 resolutions, official text only', async () => {
    const report = await collectWithoutWrites();
    expect(report.digests).toEqual([
      {
        session: '2026',
        eligibleBills: 15,
        eligibleWithCurrentDigest: 14,
        eligibleWithoutSourceDigest: 1,
        vehicleBillsWithoutSourceDigest: 1,
        resolutions: 3,
        resolutionsWithCurrentDigest: 2,
        sourceDigestNotCurrent: 0,
        sourceDigestDeferred: 0,
        multipleCurrentDigests: 0,
        examples: {
          sourceDigestNotCurrent: [],
          sourceDigestDeferred: [],
          multipleCurrentDigests: [],
          nonVehicleWithoutSourceDigest: [],
        },
      },
    ]);
    expect(report.summaryProvenance).toEqual({ generatedRows: 0, byGenerator: { lsa: 16 } });
    expect(statusOf(report, 'indiana-digest-coverage')).toBe('pass');
    expect(statusOf(report, 'summaries-official-only')).toBe('pass');
  });

  it('fails when a bill with a digest upstream has its current row forced off', async () => {
    const row = await lsaRowOf('HB 1001');
    await database.db.update(summaries).set({ isCurrent: false }).where(eq(summaries.id, row.id));
    const report = await collectWithoutWrites();
    expect(report.digests[0]).toMatchObject({
      eligibleWithCurrentDigest: 13,
      sourceDigestNotCurrent: 1,
      examples: { sourceDigestNotCurrent: ['HB 1001'] },
    });
    expect(statusOf(report, 'indiana-digest-coverage')).toBe('fail');
  });

  it('fails when the version holding the current digest is removed (it is no longer the latest live one)', async () => {
    const row = await lsaRowOf('SB 2');
    await database.db
      .update(billVersions)
      .set({ removedAt: new Date(NOW) })
      .where(eq(billVersions.id, row.versionId));
    const report = await collectWithoutWrites();
    expect(report.digests[0]).toMatchObject({
      sourceDigestNotCurrent: 1,
      examples: { sourceDigestNotCurrent: ['SB 2'] },
    });
    expect(statusOf(report, 'indiana-digest-coverage')).toBe('fail');
  });

  it('fails when a bill has two current digests', async () => {
    const row = await lsaRowOf('SB 2');
    const [earlier] = await database.db
      .select({ id: billVersions.id })
      .from(billVersions)
      .where(and(eq(billVersions.sourceKey, 'SB0002.01.INTR')));
    await database.db.insert(summaries).values({
      billVersionId: earlier?.id ?? row.versionId,
      generator: 'lsa',
      headline: 'Bail procedures.',
      bodyMarkdown: 'An older digest.',
      structured: { source: 'openstates', note: 'Digest' },
      inputSha256: 'older-digest',
      reviewStatus: 'auto_approved',
      isCurrent: true,
    });
    const report = await collectWithoutWrites();
    expect(report.digests[0]).toMatchObject({
      multipleCurrentDigests: 1,
      examples: { multipleCurrentDigests: ['SB 2'] },
    });
    expect(statusOf(report, 'indiana-digest-coverage')).toBe('fail');
  });

  it('summaries-official-only fails on an llm row and on an lsa row with a model', async () => {
    const row = await lsaRowOf('HB 1001');
    await database.db.update(summaries).set({ isCurrent: false }).where(eq(summaries.id, row.id));
    await database.db.insert(summaries).values({
      billVersionId: row.versionId,
      generator: 'llm',
      headline: 'Generated',
      bodyMarkdown: 'Generated.',
      structured: {},
      model: 'test-model',
      promptVersion: 'v0',
      inputSha256: 'generated',
      isCurrent: true,
    });
    const withLlm = await collectWithoutWrites();
    expect(withLlm.summaryProvenance).toEqual({
      generatedRows: 1,
      byGenerator: { llm: 1, lsa: 16 },
    });
    expect(statusOf(withLlm, 'summaries-official-only')).toBe('fail');

    await database.db.delete(summaries).where(eq(summaries.generator, 'llm'));
    await database.db
      .update(summaries)
      .set({ model: 'test-model' })
      .where(eq(summaries.id, row.id));
    const withModel = await collectWithoutWrites();
    expect(withModel.summaryProvenance.generatedRows).toBe(1);
    expect(statusOf(withModel, 'summaries-official-only')).toBe('fail');
  });
});
