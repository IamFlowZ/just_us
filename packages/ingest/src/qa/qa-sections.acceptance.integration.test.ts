/**
 * M1-08 AC12 / AC13 (tester): the QA sections that read removed rows, identifiers and Clerk-sourced
 * votes, against rows written directly so each case is exact. REMOVALS must split one-time re-keys
 * (`:undated` → dated cosponsor, name → person-id voter, hash → roll-call vote) from rows that vanished
 * upstream, because `ingest_runs.removed` includes the re-keys; IDENTITY must name a person id two
 * legislators claim, a senator without an LIS id and a federal identifier on a state legislator;
 * Clerk-sourced House votes (a null `source_updated_at`) are counted per session.
 */
import {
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

  it('the other removable tables report their count and no split', async () => {
    const report = await collect();
    for (const table of ['bill_actions', 'bill_versions', 'terms', 'subscriber_districts']) {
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
