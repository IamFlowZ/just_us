/**
 * M1-08 AC12 / AC13 (tester): the QA sections that read removed rows, identifiers and Clerk-sourced
 * votes, against rows written directly so each case is exact. REMOVALS must split one-time re-keys
 * (`:undated` → dated cosponsor, name → person-id voter, hash → roll-call vote) from rows that vanished
 * upstream, because `ingest_runs.removed` includes the re-keys; IDENTITY must name a person id two
 * legislators claim, a senator without an LIS id and a federal identifier on a state legislator;
 * Clerk-sourced House votes (a null `source_updated_at`) are counted per session.
 */
import {
  billActions,
  bills,
  districts,
  legislativeSessions,
  legislatorIdentifiers,
  legislators,
  seedAll,
  sponsorships,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { collectQaReport } from './collect-qa-report.js';
import type { QaReport } from './qa-report.js';

const database = useIsolatedTestDatabase();
const NOW = Date.parse('2026-10-02T12:00:00Z');
const REMOVED_AT = new Date('2026-10-01T00:00:00Z');

async function collect(): Promise<QaReport> {
  return collectQaReport({ db: database.db, clock: { now: () => NOW } });
}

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
      slug: input.name.toLowerCase().replaceAll(' ', '-'),
      displayName: input.name,
      isActive: true,
      raw: input.raw ?? null,
    })
    .returning({ id: legislators.id });
  if (row === undefined) {
    throw new Error('legislator insert returned no row');
  }
  return row.id;
}

async function openTerm(input: {
  readonly legislatorId: string;
  readonly district: string;
  readonly chamber: 'house' | 'senate';
  readonly sourceRef: string;
}): Promise<void> {
  await database.db.insert(terms).values({
    legislatorId: input.legislatorId,
    districtId: await districtId(input.district),
    chamber: input.chamber,
    startOn: '2025-01-03',
    sourceRef: input.sourceRef,
  });
}

async function termRow(input: {
  readonly legislatorId: string;
  readonly district: string;
  readonly chamber: 'house' | 'senate';
  readonly sourceRef: string;
  readonly endOn?: string;
  readonly removed?: boolean;
}): Promise<void> {
  await database.db.insert(terms).values({
    legislatorId: input.legislatorId,
    districtId: await districtId(input.district),
    chamber: input.chamber,
    startOn: '2025-01-03',
    endOn: input.endOn ?? null,
    sourceRef: input.sourceRef,
    removedAt: input.removed === true ? REMOVED_AT : null,
  });
}

async function identifier(legislatorId: string, scheme: string, value: string): Promise<void> {
  await database.db.insert(legislatorIdentifiers).values({ legislatorId, scheme, value });
}

describe('REMOVALS splits one-time re-keys from rows that vanished upstream', () => {
  let billId = '';
  let stateSession = '';
  let voteId = '';

  beforeEach(async () => {
    await seedAll(database.db);
    stateSession = await sessionId('state', '2026');
    const [bill] = await database.db
      .insert(bills)
      .values({
        level: 'state',
        source: 'openstates',
        sourceId: 'ocd-bill/1',
        sessionId: stateSession,
        chamber: 'house',
        billType: 'hb',
        number: 1,
        identifier: 'HB 1',
        slug: 'hb-1-2026',
        title: 'A bill',
        detailFetchedAt: new Date(NOW),
      })
      .returning({ id: bills.id });
    billId = bill?.id ?? '';
    const [vote] = await database.db
      .insert(votes)
      .values({
        level: 'state',
        chamber: 'house',
        source: 'openstates',
        sourceId: 'in:2026:house:rc:1',
        sessionId: stateSession,
        billId,
        votedOn: '2026-02-10',
        question: 'HB 1 - 3rd Reading',
        result: 'Passed',
      })
      .returning({ id: votes.id });
    voteId = vote?.id ?? '';
  });

  function removal(report: QaReport, table: string) {
    const found = report.removals.find((entry) => entry.table === table);
    if (found === undefined) {
      throw new Error(`no removals entry for ${table}`);
    }
    return found;
  }

  it('sponsorships: the :undated cosponsorship replaced by a dated one is superseded; a withdrawn one vanished', async () => {
    const base = { billId, sponsorName: 'Baird J', role: 'cosponsor', isPrimary: false } as const;
    await database.db.insert(sponsorships).values([
      { ...base, sourceKey: 'cosponsor:B001307:undated', removedAt: REMOVED_AT },
      { ...base, sourceKey: 'cosponsor:B001307:2026-06-30' },
      {
        ...base,
        sponsorName: 'Gone G',
        sourceKey: 'cosponsor:G000001:2026-01-01',
        removedAt: REMOVED_AT,
      },
      // Same name but another role: not the same identity, so not a supersession.
      {
        ...base,
        sponsorName: 'Role R',
        role: 'sponsor',
        isPrimary: true,
        sourceKey: 'sponsor:R000001',
      },
      {
        ...base,
        sponsorName: 'Role R',
        sourceKey: 'cosponsor:R000001:undated',
        removedAt: REMOVED_AT,
      },
    ]);
    expect(removal(await collect(), 'sponsorships')).toEqual({
      table: 'sponsorships',
      removed: 3,
      superseded: 1,
      vanished: 2,
    });
  });

  it('a removed row does not count as superseded by another REMOVED row', async () => {
    const base = { billId, sponsorName: 'Baird J', role: 'cosponsor', isPrimary: false } as const;
    await database.db.insert(sponsorships).values([
      { ...base, sourceKey: 'cosponsor:B001307:undated', removedAt: REMOVED_AT },
      { ...base, sourceKey: 'cosponsor:B001307:2026-06-30', removedAt: REMOVED_AT },
    ]);
    expect(removal(await collect(), 'sponsorships')).toMatchObject({
      removed: 2,
      superseded: 0,
      vanished: 2,
    });
  });

  it('vote_positions: a name-keyed voter replaced by a person-id key is superseded', async () => {
    const base = { voteId, option: 'yes', rawOption: 'Yea' } as const;
    await database.db.insert(votePositions).values([
      { ...base, voterKey: 'name:walker g', voterName: 'Walker G', removedAt: REMOVED_AT },
      { ...base, voterKey: 'ocd-person/walker', voterName: 'Walker G' },
      { ...base, voterKey: 'name:gone g', voterName: 'Gone G', removedAt: REMOVED_AT },
    ]);
    expect(removal(await collect(), 'vote_positions')).toMatchObject({
      removed: 2,
      superseded: 1,
      vanished: 1,
    });
  });

  it('votes: a hash-keyed roll call replaced by its roll-call-number key is superseded; a vanished vote is not', async () => {
    const same = {
      level: 'state',
      chamber: 'house',
      source: 'openstates',
      sessionId: stateSession,
      billId,
      votedOn: '2026-02-12',
      question: 'HB 1 - Amendment 1',
      result: 'Passed',
    } as const;
    await database.db.insert(votes).values([
      { ...same, sourceId: 'in:2026:house:hash:abc', removedAt: REMOVED_AT },
      { ...same, sourceId: 'in:2026:house:rc:2' },
      {
        ...same,
        sourceId: 'in:2026:house:rc:3',
        question: 'HB 1 - Amendment 2',
        removedAt: REMOVED_AT,
      },
    ]);
    expect(removal(await collect(), 'votes')).toMatchObject({
      removed: 2,
      superseded: 1,
      vanished: 1,
    });
  });

  it('a term re-dated by the M2-17 backfill is superseded by its live successor; a term gone with no successor vanished', async () => {
    const genda = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/genda',
      name: 'Mark Genda',
    });
    // Re-dated: the derived row removed, the published row live (same district and chamber).
    await database.db.insert(terms).values([
      {
        legislatorId: genda,
        districtId: await districtId('IN-HD-41'),
        chamber: 'house',
        startOn: '2025-11-18',
        sourceRef: 'openstates:current_role',
        removedAt: REMOVED_AT,
      },
      {
        legislatorId: genda,
        districtId: await districtId('IN-HD-41'),
        chamber: 'house',
        startOn: '2022-11-09',
        startSource: 'published',
        sourceRef: 'openstates:current_role',
      },
    ]);
    // Another legislator's live term in the same district is no sibling of a third one's removed row.
    const other = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/other',
      name: 'Olive Other',
    });
    await termRow({
      legislatorId: other,
      district: 'IN-HD-42',
      chamber: 'house',
      sourceRef: 'openstates:current_role',
      removed: true,
    });
    await termRow({
      legislatorId: genda,
      district: 'IN-HD-42',
      chamber: 'house',
      sourceRef: 'openstates:current_role',
    });
    expect(removal(await collect(), 'terms')).toEqual({
      table: 'terms',
      removed: 2,
      superseded: 1,
      vanished: 1,
    });
  });

  it('a removed federal term is vanished, never superseded, even beside a live term in the same seat', async () => {
    const member = await legislator({
      source: 'congress_gov',
      sourceId: 'F000002',
      name: 'Federal Two',
    });
    await termRow({
      legislatorId: member,
      district: 'IN-CD-05',
      chamber: 'house',
      sourceRef: 'congress:119',
      removed: true,
    });
    await database.db.insert(terms).values({
      legislatorId: member,
      districtId: await districtId('IN-CD-05'),
      chamber: 'house',
      startOn: '2027-01-03',
      sourceRef: 'congress:119',
    });
    expect(removal(await collect(), 'terms')).toEqual({
      table: 'terms',
      removed: 1,
      superseded: 0,
      vanished: 1,
    });
  });

  it('the other removable tables report their count and no split', async () => {
    const report = await collect();
    for (const table of ['bill_actions', 'bill_versions', 'subscriber_districts']) {
      expect(removal(report, table), table).toEqual({
        table,
        removed: 0,
        superseded: null,
        vanished: null,
      });
    }
  });
});

describe('IDENTITY', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('names a person id two stored Indiana legislators claim', async () => {
    const original = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/aaaa',
      name: 'Alma Original',
    });
    const claimant = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/bbbb',
      name: 'Boris Claimant',
      raw: { other_identifiers: [{ scheme: 'openstates', identifier: 'ocd-person/aaaa' }] },
    });
    expect(original).not.toBe(claimant);
    const report = await collect();
    expect(report.identity.indianaPersonIdConflicts).toEqual([
      { personId: 'ocd-person/aaaa', legislators: ['Alma Original', 'Boris Claimant'] },
    ]);
    const check = report.checks.find((entry) => entry.id === 'identifier-conflicts');
    expect(check?.status).toBe('warn');
    expect(check?.observed).toContain(
      'ocd-person/aaaa claimed by Alma Original and Boris Claimant',
    );
  });

  it('fails on a tracked senator without an LIS id and a tracked member without a bioguide id', async () => {
    const senator = await legislator({
      source: 'congress_gov',
      sourceId: 'Y000064',
      name: 'Todd Young',
    });
    await openTerm({
      legislatorId: senator,
      district: 'IN-US-SEN',
      chamber: 'senate',
      sourceRef: 'congress:119',
    });
    await identifier(senator, 'bioguide', 'Y000064');
    const representative = await legislator({
      source: 'congress_gov',
      sourceId: 'C001072',
      name: 'André Carson',
    });
    await openTerm({
      legislatorId: representative,
      district: 'IN-CD-07',
      chamber: 'house',
      sourceRef: 'congress:119',
    });
    // No identifier rows at all for the representative.
    const report = await collect();
    expect(report.identity.federalMissingIdentifiers).toEqual([
      { name: 'André Carson', chamber: 'house', missing: ['bioguide'] },
      { name: 'Todd Young', chamber: 'senate', missing: ['lis'] },
    ]);
    const check = report.checks.find((entry) => entry.id === 'identifier-conflicts');
    expect(check?.status).toBe('fail');
    expect(check?.observed).toContain('Todd Young (senate) lacks lis');
    expect(check?.observed).toContain('André Carson (house) lacks bioguide');
  });

  it('a senator with both identifiers, and a House member with a bioguide id only, is complete', async () => {
    const senator = await legislator({
      source: 'congress_gov',
      sourceId: 'B001299',
      name: 'Jim Banks',
    });
    await openTerm({
      legislatorId: senator,
      district: 'IN-US-SEN',
      chamber: 'senate',
      sourceRef: 'congress:119',
    });
    await identifier(senator, 'bioguide', 'B001299');
    await identifier(senator, 'lis', 'S429');
    const representative = await legislator({
      source: 'congress_gov',
      sourceId: 'C001072',
      name: 'André Carson',
    });
    await openTerm({
      legislatorId: representative,
      district: 'IN-CD-07',
      chamber: 'house',
      sourceRef: 'congress:119',
    });
    await identifier(representative, 'bioguide', 'C001072');
    expect((await collect()).identity.federalMissingIdentifiers).toEqual([]);
  });

  it('lists a federal-scheme identifier held by a state legislator (a crosswalk mistake)', async () => {
    const stateLegislator = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/cccc',
      name: 'Cora State',
    });
    await identifier(stateLegislator, 'bioguide', 'X000001');
    await identifier(stateLegislator, 'openstates', 'ocd-person/cccc');
    const report = await collect();
    expect(report.identity.federalIdentifiersOnStateLegislators).toEqual([
      { name: 'Cora State', scheme: 'bioguide', value: 'X000001' },
    ]);
    expect(report.checks.find((entry) => entry.id === 'identifier-conflicts')?.status).toBe('warn');
  });
});

describe('Clerk-sourced House votes', () => {
  let session = '';

  beforeEach(async () => {
    await seedAll(database.db);
    session = await sessionId('federal', '119');
  });

  async function houseVotes(count: number, congressSession: 1 | 2, sourceUpdatedAt: Date | null) {
    await database.db.insert(votes).values(
      Array.from({ length: count }, (_, index) => ({
        level: 'federal' as const,
        chamber: 'house' as const,
        source: 'congress_gov' as const,
        sourceId: `119-${congressSession}-${sourceUpdatedAt === null ? 'c' : 'a'}${index}`,
        sessionId: session,
        rollCallNumber: index + 1,
        congressSession,
        votedOn: '2026-03-01',
        question: 'On Passage',
        result: 'Passed',
        yesCount: 220,
        noCount: 200,
        sourceUpdatedAt,
      })),
    );
  }

  it('counts only rows without a source update, per session, and warns above 25', async () => {
    await houseVotes(25, 1, null);
    await houseVotes(40, 1, new Date('2026-03-02T00:00:00Z'));
    await houseVotes(26, 2, null);
    const report = await collect();
    const clerk = (congressSession: number) =>
      report.votes.find(
        (group) =>
          group.source === 'congress_gov' &&
          group.chamber === 'house' &&
          group.congressSession === congressSession,
      )?.clerkSourced;
    expect(clerk(1)).toBe(25);
    expect(clerk(2)).toBe(26);
    const check = report.checks.find((entry) => entry.id === 'clerk-sourced-votes');
    // 26 in one session is over the bar even though the other session is exactly at it.
    expect(check?.status).toBe('warn');
    expect(check?.observed).toContain('congress_gov house 119-1 25');
    expect(check?.observed).toContain('congress_gov house 119-2 26');
  });

  it('exactly 25 in every session passes', async () => {
    await houseVotes(25, 1, null);
    await houseVotes(25, 2, null);
    expect(
      (await collect()).checks.find((entry) => entry.id === 'clerk-sourced-votes')?.status,
    ).toBe('pass');
  });
});

describe('ROSTER: the tracked federal delegation', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('lists only Congress.gov legislators with a live, open term of the current Congress', async () => {
    const serving = await legislator({
      source: 'congress_gov',
      sourceId: 'S001188',
      name: 'Marlin Stutzman',
    });
    await termRow({
      legislatorId: serving,
      district: 'IN-CD-03',
      chamber: 'house',
      sourceRef: 'congress:119',
    });
    await identifier(serving, 'bioguide', 'S001188');
    // Left office mid-Congress: the term is closed.
    const left = await legislator({
      source: 'congress_gov',
      sourceId: 'L000001',
      name: 'Larry Left',
    });
    await termRow({
      legislatorId: left,
      district: 'IN-CD-04',
      chamber: 'house',
      sourceRef: 'congress:119',
      endOn: '2026-06-30',
    });
    // A term the ingest marked removed.
    const retracted = await legislator({
      source: 'congress_gov',
      sourceId: 'R000001',
      name: 'Rita Retracted',
    });
    await termRow({
      legislatorId: retracted,
      district: 'IN-CD-05',
      chamber: 'house',
      sourceRef: 'congress:119',
      removed: true,
    });
    // An earlier Congress's open term (the previous delegation, not yet closed).
    const earlier = await legislator({
      source: 'congress_gov',
      sourceId: 'E000001',
      name: 'Earl Earlier',
    });
    await termRow({
      legislatorId: earlier,
      district: 'IN-CD-06',
      chamber: 'house',
      sourceRef: 'congress:118',
    });
    // A state legislator holding a federal-looking term is not a federal member.
    const state = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/dddd',
      name: 'Dana State',
    });
    await termRow({
      legislatorId: state,
      district: 'IN-CD-07',
      chamber: 'house',
      sourceRef: 'congress:119',
    });

    const report = await collect();
    expect(report.roster.federal.congress).toBe(119);
    expect(report.roster.federal.members.map((member) => member.name)).toEqual(['Marlin Stutzman']);
    // The departed, the retracted and the earlier member are not "missing identifiers" either.
    expect(report.identity.federalMissingIdentifiers).toEqual([]);
    expect(report.checks.find((entry) => entry.id === 'federal-delegation')?.status).toBe('warn');
  });

  it('reads the Congress from the clock: on 3 Jan 2027 the 120th delegation is the one tracked', async () => {
    const member = await legislator({
      source: 'congress_gov',
      sourceId: 'Y000067',
      name: 'Rudy Yakym',
    });
    await termRow({
      legislatorId: member,
      district: 'IN-CD-02',
      chamber: 'house',
      sourceRef: 'congress:119',
    });
    await identifier(member, 'bioguide', 'Y000067');
    const before = await collectQaReport({
      db: database.db,
      clock: { now: () => Date.parse('2027-01-02T12:00:00Z') },
    });
    expect(before.roster.federal).toMatchObject({ congress: 119 });
    expect(before.roster.federal.members.map((entry) => entry.name)).toEqual(['Rudy Yakym']);
    const after = await collectQaReport({
      db: database.db,
      clock: { now: () => Date.parse('2027-01-03T17:00:00Z') },
    });
    expect(after.roster.federal.congress).toBe(120);
    expect(after.roster.federal.members).toEqual([]);
    expect(after.checks.find((entry) => entry.id === 'federal-delegation')?.status).toBe('warn');
  });
});

describe('ROSTER: who holds an Indiana seat across the 3–4 November 2026 turnover (the hard date)', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  const SEAT = 'IN-HD-37';
  const clockAt = (iso: string) => ({ now: () => Date.parse(iso) });

  async function arrange(): Promise<void> {
    const outgoing = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/out',
      name: 'Olive Outgoing',
    });
    await termRow({
      legislatorId: outgoing,
      district: SEAT,
      chamber: 'house',
      sourceRef: 'openstates:current_role',
      endOn: '2026-11-03',
    });
    const incoming = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/in',
      name: 'Ivan Incoming',
    });
    await database.db.insert(terms).values({
      legislatorId: incoming,
      districtId: await districtId(SEAT),
      chamber: 'house',
      startOn: '2026-11-04',
      sourceRef: 'openstates:current_role',
    });
  }

  async function seatAt(iso: string) {
    const report = await collectQaReport({ db: database.db, clock: clockAt(iso) });
    const house = report.roster.indiana.find((seats) => seats.chamber === 'house');
    return {
      date: report.roster.indianaDate,
      filled: house?.vacantDistricts.includes(SEAT) === false,
      overfull: house?.overfullDistricts.includes(SEAT) ?? false,
    };
  }

  it('reads the Indiana-local date: 23:59 on 3 Nov is still the outgoing member’s day, 00:00 on 4 Nov the next', async () => {
    await arrange();
    // Indiana is on Eastern time; standard time began 1 Nov 2026, so midnight is 05:00Z.
    expect(await seatAt('2026-11-04T04:59:59.999Z')).toEqual({
      date: '2026-11-03',
      filled: true,
      overfull: false,
    });
    expect(await seatAt('2026-11-04T05:00:00.000Z')).toEqual({
      date: '2026-11-04',
      filled: true,
      overfull: false,
    });
  });

  it('never counts two holders for the seat on either side of the boundary (term end is inclusive)', async () => {
    await arrange();
    for (const instant of [
      '2026-11-03T12:00:00Z',
      '2026-11-04T04:59:59Z',
      '2026-11-04T05:00:00Z',
      '2026-11-05T12:00:00Z',
    ]) {
      expect((await seatAt(instant)).overfull, instant).toBe(false);
    }
  });

  it('daylight saving: the same wall-clock midnight is 04:00Z before 1 Nov and 05:00Z after', async () => {
    await arrange();
    expect((await seatAt('2026-10-31T03:59:59Z')).date).toBe('2026-10-30');
    expect((await seatAt('2026-10-31T04:00:00Z')).date).toBe('2026-10-31');
    expect((await seatAt('2026-11-02T04:59:59Z')).date).toBe('2026-11-01');
    expect((await seatAt('2026-11-02T05:00:00Z')).date).toBe('2026-11-02');
  });
});

describe('VOTER CHAMBER: live Indiana positions credited outside the vote chamber (M2-14)', () => {
  let stateSession = '';
  let federalSession = '';

  beforeEach(async () => {
    await seedAll(database.db);
    stateSession = await sessionId('state', '2026');
    federalSession = await sessionId('federal', '119');
  });

  async function senateVote(input: {
    readonly key: string;
    readonly votedOn: string;
    readonly removed?: boolean;
    readonly federal?: boolean;
  }): Promise<string> {
    const [row] = await database.db
      .insert(votes)
      .values({
        level: input.federal === true ? 'federal' : 'state',
        chamber: 'senate',
        source: input.federal === true ? 'congress_gov' : 'openstates',
        sourceId: input.key,
        sessionId: input.federal === true ? federalSession : stateSession,
        votedOn: input.votedOn,
        question: 'SB 1 - 3rd Reading',
        result: 'pass',
        removedAt: input.removed === true ? REMOVED_AT : null,
      })
      .returning({ id: votes.id });
    if (row === undefined) {
      throw new Error('vote insert returned no row');
    }
    return row.id;
  }

  async function position(input: {
    readonly voteId: string;
    readonly voterName: string;
    readonly legislatorId: string | null;
    readonly removed?: boolean;
  }): Promise<void> {
    await database.db.insert(votePositions).values({
      voteId: input.voteId,
      legislatorId: input.legislatorId,
      voterKey: `name:${input.voterName.toLowerCase()}`,
      voterName: input.voterName,
      option: 'yes',
      rawOption: 'yes',
      removedAt: input.removed === true ? REMOVED_AT : null,
    });
  }

  it('fails on a House member and on a vote the day after a term ends; warns on no live terms; ignores the rest', async () => {
    const blake = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/blake',
      name: 'Blake Johnson',
    });
    await termRow({
      legislatorId: blake,
      district: 'IN-HD-01',
      chamber: 'house',
      sourceRef: 'openstates:current_role',
    });
    const tyler = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/tyler',
      name: 'Tyler Johnson',
    });
    await termRow({
      legislatorId: tyler,
      district: 'IN-SD-14',
      chamber: 'senate',
      sourceRef: 'openstates:current_role',
    });
    const retiree = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/retiree',
      name: 'Ruth Retiree',
    });
    await termRow({
      legislatorId: retiree,
      district: 'IN-SD-15',
      chamber: 'senate',
      sourceRef: 'openstates:current_role',
      endOn: '2026-06-30',
    });
    // Its only term is removed: no live term at all.
    const ghost = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/ghost',
      name: 'Gary Ghost',
    });
    await termRow({
      legislatorId: ghost,
      district: 'IN-SD-16',
      chamber: 'senate',
      sourceRef: 'openstates:current_role',
      removed: true,
    });
    const zay = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/zay',
      name: 'Andy Zay',
    });

    const february = await senateVote({ key: 'in:2026:senate:rc:10', votedOn: '2026-02-10' });
    await position({ voteId: february, voterName: 'Johnson', legislatorId: blake });
    await position({ voteId: february, voterName: 'Johnson, T', legislatorId: tyler });
    await position({ voteId: february, voterName: 'Zay', legislatorId: zay });
    await position({ voteId: february, voterName: 'Ghost', legislatorId: ghost });
    await position({ voteId: february, voterName: 'Nobody', legislatorId: null });
    await position({ voteId: february, voterName: 'Blake', legislatorId: blake, removed: true });
    const lastDay = await senateVote({ key: 'in:2026:senate:rc:20', votedOn: '2026-06-30' });
    await position({ voteId: lastDay, voterName: 'Retiree', legislatorId: retiree });
    const dayAfter = await senateVote({ key: 'in:2026:senate:rc:21', votedOn: '2026-07-01' });
    await position({ voteId: dayAfter, voterName: 'Retiree', legislatorId: retiree });
    const removedVote = await senateVote({
      key: 'in:2026:senate:rc:11',
      votedOn: '2026-02-10',
      removed: true,
    });
    await position({ voteId: removedVote, voterName: 'Johnson', legislatorId: blake });
    const federalVote = await senateVote({
      key: '119-2-00010',
      votedOn: '2026-02-10',
      federal: true,
    });
    await position({ voteId: federalVote, voterName: 'Johnson', legislatorId: blake });

    const report = await collect();
    expect(report.voterChamberMismatches).toEqual([
      {
        session: '2026',
        chamber: 'senate',
        voterName: 'Johnson',
        legislatorSlug: 'blake-johnson',
        legislatorName: 'Blake Johnson',
        kind: 'not-seated',
        positions: 1,
        votes: 1,
      },
      {
        session: '2026',
        chamber: 'senate',
        voterName: 'Retiree',
        legislatorSlug: 'ruth-retiree',
        legislatorName: 'Ruth Retiree',
        kind: 'not-seated',
        positions: 1,
        votes: 1,
      },
      {
        session: '2026',
        chamber: 'senate',
        voterName: 'Ghost',
        legislatorSlug: 'gary-ghost',
        legislatorName: 'Gary Ghost',
        kind: 'no-terms',
        positions: 1,
        votes: 1,
      },
      {
        session: '2026',
        chamber: 'senate',
        voterName: 'Zay',
        legislatorSlug: 'andy-zay',
        legislatorName: 'Andy Zay',
        kind: 'no-terms',
        positions: 1,
        votes: 1,
      },
    ]);
    expect(
      report.checks.find((check) => check.id === 'indiana-voter-chamber-mismatch')?.status,
    ).toBe('fail');
  });

  it('D1: the earliest live term is open-ended backwards; a later term (a mover) keeps its start', async () => {
    // Derived after the election: the only term starts 2026-11-04, the vote is in 2025.
    const tyler = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/tyler',
      name: 'Tyler Johnson',
    });
    await database.db.insert(terms).values({
      legislatorId: tyler,
      districtId: await districtId('IN-SD-14'),
      chamber: 'senate',
      startOn: '2026-11-04',
      sourceRef: 'openstates:current_role',
    });
    const mover = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/mover',
      name: 'Morgan Mover',
    });
    await database.db.insert(terms).values([
      {
        legislatorId: mover,
        districtId: await districtId('IN-HD-02'),
        chamber: 'house',
        startOn: '2022-11-09',
        endOn: '2024-11-05',
        sourceRef: 'openstates:current_role',
      },
      {
        legislatorId: mover,
        districtId: await districtId('IN-SD-17'),
        chamber: 'senate',
        startOn: '2024-11-06',
        sourceRef: 'openstates:current_role',
      },
    ]);
    const old = await senateVote({ key: 'in:2024:senate:rc:5', votedOn: '2024-02-01' });
    await position({ voteId: old, voterName: 'Johnson', legislatorId: tyler });
    await position({ voteId: old, voterName: 'Mover', legislatorId: mover });
    const report = await collect();
    expect(
      report.voterChamberMismatches.map((entry) => [entry.legislatorSlug, entry.kind]),
    ).toEqual([['morgan-mover', 'not-seated']]);
  });

  it('counts positions and distinct votes per printed name', async () => {
    const blake = await legislator({
      source: 'openstates',
      sourceId: 'ocd-person/blake',
      name: 'Blake Johnson',
    });
    await termRow({
      legislatorId: blake,
      district: 'IN-HD-01',
      chamber: 'house',
      sourceRef: 'openstates:current_role',
    });
    for (const [index, votedOn] of ['2026-01-08', '2026-01-09', '2026-01-12'].entries()) {
      const voteId = await senateVote({ key: `in:2026:senate:rc:${index + 1}`, votedOn });
      await position({ voteId, voterName: 'Johnson', legislatorId: blake });
    }
    const report = await collect();
    expect(report.voterChamberMismatches).toMatchObject([{ positions: 3, votes: 3 }]);
  });

  describe('OPEN FIRST TERM: positions seated only through the open-first-term allowance (M2-17)', () => {
    async function seated(input: {
      readonly name: string;
      readonly district: string;
      readonly chamber: 'house' | 'senate';
      readonly startOn: string;
      readonly endOn?: string;
      readonly startSource?: 'derived' | 'published';
      readonly removed?: boolean;
      readonly legislatorId?: string;
    }): Promise<string> {
      const legislatorId =
        input.legislatorId ??
        (await legislator({
          source: 'openstates',
          sourceId: `ocd-person/${input.name.toLowerCase().replaceAll(' ', '-')}`,
          name: input.name,
        }));
      await database.db.insert(terms).values({
        legislatorId,
        districtId: await districtId(input.district),
        chamber: input.chamber,
        startOn: input.startOn,
        endOn: input.endOn ?? null,
        startSource: input.startSource ?? 'derived',
        endSource: 'derived',
        sourceRef: 'openstates:current_role',
        removedAt: input.removed === true ? REMOVED_AT : null,
      });
      return legislatorId;
    }

    it('counts allowance-only positions with the term start and source; strict seats, mismatches and removed rows are not counted', async () => {
      // The fresh post-election shape: every term starts 2026-11-04 (derived).
      const tyler = await seated({
        name: 'Tyler Johnson',
        district: 'IN-SD-14',
        chamber: 'senate',
        startOn: '2026-11-04',
      });
      const rhonda = await seated({
        name: 'Rhonda Rogers',
        district: 'IN-SD-15',
        chamber: 'senate',
        startOn: '2026-11-04',
      });
      // Published (M2-17 backfill) but after the vote: no allowance since M2-21, so a mismatch.
      const late = await seated({
        name: 'Lana Late',
        district: 'IN-SD-16',
        chamber: 'senate',
        startOn: '2026-02-01',
        startSource: 'published',
      });
      // Strictly seated by a published start before the vote.
      const seatedStrictly = await seated({
        name: 'Sam Seated',
        district: 'IN-SD-17',
        chamber: 'senate',
        startOn: '2022-11-09',
        startSource: 'published',
      });
      // House only: a mismatch (indiana-voter-chamber-mismatch), never counted here.
      const houseMember = await seated({
        name: 'Hal House',
        district: 'IN-HD-01',
        chamber: 'house',
        startOn: '2026-11-04',
      });
      // A removed earlier senate term does not seat Rhonda strictly, nor move her earliest start.
      await seated({
        name: 'Rhonda Rogers',
        legislatorId: rhonda,
        district: 'IN-SD-15',
        chamber: 'senate',
        startOn: '2025-11-18',
        removed: true,
      });

      const first = await senateVote({ key: 'in:2026:senate:rc:1', votedOn: '2026-01-14' });
      const second = await senateVote({ key: 'in:2026:senate:rc:2', votedOn: '2026-01-20' });
      const removedVote = await senateVote({
        key: 'in:2026:senate:rc:3',
        votedOn: '2026-01-21',
        removed: true,
      });
      for (const voteId of [first, second]) {
        await position({ voteId, voterName: 'Johnson T', legislatorId: tyler });
        await position({ voteId, voterName: 'Late', legislatorId: late });
        await position({ voteId, voterName: 'Seated', legislatorId: seatedStrictly });
        await position({ voteId, voterName: 'House', legislatorId: houseMember });
      }
      await position({ voteId: first, voterName: 'Rogers', legislatorId: rhonda });
      await position({ voteId: second, voterName: 'Rogers', legislatorId: rhonda, removed: true });
      await position({ voteId: removedVote, voterName: 'Johnson T', legislatorId: tyler });

      const report = await collect();
      const common = { session: '2026', chamber: 'senate' } as const;
      expect(report.openFirstTermSeatings).toEqual([
        {
          ...common,
          legislatorSlug: 'rhonda-rogers',
          legislatorName: 'Rhonda Rogers',
          termStartOn: '2026-11-04',
          termStartSource: 'derived',
          positions: 1,
          votes: 1,
          earliestVotedOn: '2026-01-14',
          latestVotedOn: '2026-01-14',
        },
        {
          ...common,
          legislatorSlug: 'tyler-johnson',
          legislatorName: 'Tyler Johnson',
          termStartOn: '2026-11-04',
          termStartSource: 'derived',
          positions: 2,
          votes: 2,
          earliestVotedOn: '2026-01-14',
          latestVotedOn: '2026-01-20',
        },
      ]);
      // Disjoint from the mismatch check: Hal and Lana (published start after the votes) are there.
      expect(report.voterChamberMismatches.map((entry) => entry.legislatorSlug)).toEqual([
        'hal-house',
        'lana-late',
      ]);
      expect(
        report.voterChamberMismatches.find((entry) => entry.legislatorSlug === 'lana-late'),
      ).toEqual({
        ...common,
        voterName: 'Late',
        legislatorSlug: 'lana-late',
        legislatorName: 'Lana Late',
        kind: 'not-seated',
        positions: 2,
        votes: 2,
      });
      expect(report.indianaOpenTermStarts).toEqual({ published: 2, derived: 3 });
      expect(report.checks.find((check) => check.id === 'indiana-open-first-term-seating')).toEqual(
        expect.objectContaining({
          status: 'warn',
          observed:
            '3 positions on 2 votes (2 legislators) seated only through the open-first-term allowance; open Indiana terms: 2 published starts, 3 derived',
        }),
      );
    });

    it('three allowance-seated legislators on one roll call: 3 positions on 1 vote (distinct totals)', async () => {
      const shared = await senateVote({ key: 'in:2026:senate:rc:7', votedOn: '2026-01-14' });
      for (const [name, district] of [
        ['Ada One', 'IN-SD-21'],
        ['Bo Two', 'IN-SD-22'],
        ['Cy Three', 'IN-SD-23'],
      ] as const) {
        const legislatorId = await seated({
          name,
          district,
          chamber: 'senate',
          startOn: '2026-11-04',
        });
        await position({ voteId: shared, voterName: name, legislatorId });
      }
      const report = await collect();
      expect(report.openFirstTermSeatings.map((entry) => entry.votes)).toEqual([1, 1, 1]);
      expect(report.openFirstTermSeatingTotals).toEqual({ positions: 3, votes: 1, legislators: 3 });
      expect(
        report.checks.find((check) => check.id === 'indiana-open-first-term-seating')?.observed,
      ).toMatch(/^3 positions on 1 vote \(3 legislators\)/);
    });

    it('two earliest terms in the vote chamber starting the same day count the position once, under the derived one (M2-21)', async () => {
      const twin = await seated({
        name: 'Tess Twin',
        district: 'IN-SD-24',
        chamber: 'senate',
        startOn: '2026-11-04',
      });
      await seated({
        name: 'Tess Twin',
        legislatorId: twin,
        district: 'IN-SD-25',
        chamber: 'senate',
        startOn: '2026-11-04',
        startSource: 'published',
      });
      const voteId = await senateVote({ key: 'in:2026:senate:rc:8', votedOn: '2026-01-14' });
      await position({ voteId, voterName: 'Twin', legislatorId: twin });
      const report = await collect();
      expect(
        report.openFirstTermSeatings.map((entry) => [
          entry.legislatorSlug,
          entry.termStartSource,
          entry.positions,
        ]),
      ).toEqual([['tess-twin', 'derived', 1]]);
      expect(report.openFirstTermSeatingTotals).toEqual({ positions: 1, votes: 1, legislators: 1 });
    });

    it("a mover's later term never grants the allowance; closed and federal terms stay out of the open-term split", async () => {
      const mover = await seated({
        name: 'Morgan Mover',
        district: 'IN-HD-02',
        chamber: 'house',
        startOn: '2022-11-09',
        endOn: '2024-11-05',
        startSource: 'published',
      });
      await seated({
        name: 'Morgan Mover',
        legislatorId: mover,
        district: 'IN-SD-17',
        chamber: 'senate',
        startOn: '2024-11-06',
      });
      const federal = await legislator({
        source: 'congress_gov',
        sourceId: 'F000001',
        name: 'Federal Member',
      });
      await termRow({
        legislatorId: federal,
        district: 'IN-CD-04',
        chamber: 'house',
        sourceRef: 'congress:119',
      });
      const old = await senateVote({ key: 'in:2024:senate:rc:5', votedOn: '2024-02-01' });
      await position({ voteId: old, voterName: 'Mover', legislatorId: mover });

      const report = await collect();
      expect(report.openFirstTermSeatings).toEqual([]);
      expect(report.indianaOpenTermStarts).toEqual({ published: 0, derived: 1 });
      expect(
        report.checks.find((check) => check.id === 'indiana-open-first-term-seating')?.status,
      ).toBe('pass');
    });
  });
});

describe('LATEST-ACTION DRIFT (M2-18 U1)', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  async function bill(input: {
    readonly source: 'openstates' | 'congress_gov';
    readonly slug: string;
    readonly number: number;
    readonly stored: { readonly on: string; readonly text: string };
    readonly partial?: boolean;
  }): Promise<string> {
    const federal = input.source === 'congress_gov';
    const [row] = await database.db
      .insert(bills)
      .values({
        level: federal ? 'federal' : 'state',
        source: input.source,
        sourceId: `test-${input.slug}`,
        sessionId: await sessionId(federal ? 'federal' : 'state', federal ? '119' : '2026'),
        chamber: 'house',
        billType: federal ? 'hr' : 'hb',
        number: input.number,
        identifier: `${federal ? 'H.R.' : 'HB'} ${input.number}`,
        slug: input.slug,
        title: input.slug,
        latestActionOn: input.stored.on,
        latestActionText: input.stored.text,
        detailFetchedAt: input.partial === true ? null : new Date('2026-10-01T00:00:00Z'),
      })
      .returning({ id: bills.id });
    if (row === undefined) {
      throw new Error('bill insert returned no row');
    }
    return row.id;
  }

  it('fails on a drifted Indiana bill and names it; a partial federal bill without actions is not counted', async () => {
    const drifted = await bill({
      source: 'openstates',
      slug: 'hb-1001-2026',
      number: 1001,
      stored: { on: '2026-02-27', text: 'Signed by the President Pro Tempore' },
    });
    await database.db.insert(billActions).values([
      {
        billId: drifted,
        sequence: 24,
        actedOn: '2026-03-04',
        description: 'Signed by the Governor',
        sourceKey: 'order:24',
      },
      {
        billId: drifted,
        sequence: 25,
        actedOn: '2026-02-27',
        description: 'Signed by the President Pro Tempore',
        sourceKey: 'order:25',
      },
    ]);
    // A removed newer action does not count: the bill's stored action is its newest LIVE action.
    const current = await bill({
      source: 'openstates',
      slug: 'hb-1002-2026',
      number: 1002,
      stored: { on: '2026-01-10', text: 'First reading' },
    });
    await database.db.insert(billActions).values([
      {
        billId: current,
        sequence: 1,
        actedOn: '2026-01-10',
        description: 'First reading',
        sourceKey: 'order:1',
      },
      {
        billId: current,
        sequence: 2,
        actedOn: '2026-01-20',
        description: 'Withdrawn upstream',
        sourceKey: 'order:2',
        removedAt: REMOVED_AT,
      },
    ]);
    await bill({
      source: 'congress_gov',
      slug: 'hr-77-119',
      number: 77,
      stored: { on: '2026-05-01', text: 'From the member listing' },
      partial: true,
    });

    const report = await collect();
    expect(report.latestActionDrift).toEqual([
      { source: 'openstates', billsWithLiveActions: 2, drifted: 1, exampleSlugs: ['hb-1001-2026'] },
      { source: 'congress_gov', billsWithLiveActions: 0, drifted: 0, exampleSlugs: [] },
    ]);
    expect(report.checks.find((entry) => entry.id === 'latest-action-drift')).toMatchObject({
      status: 'fail',
      observed: 'openstates 1 of 2 (hb-1001-2026); congress_gov 0 of 0',
    });
  });
});
