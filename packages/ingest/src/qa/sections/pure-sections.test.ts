/** The pure halves of the QA sections: summaries over rows the SQL returns. */
import { describe, expect, it } from 'vitest';
import { findMissingFederalIdentifiers } from './identity.js';
import {
  type QaRunRow,
  readRunCounts,
  type SourceUpdateIndex,
  summarizeScopeRuns,
} from './ingest-runs.js';
import { summarizeOpenFirstTermSeatings } from './open-first-term-seating.js';
import { summarizeSpeakerCredits } from './presiding-officer.js';
import { bulkCsvUrlOf, summarizeSeats } from './sessions-and-roster.js';
import { planTableCounts } from './table-counts.js';
import { sortUnresolvedNames } from './unresolved.js';
import { summarizeVoterChamberMismatches } from './voter-chamber-mismatch.js';
import { NO_MOTION_KIND, type QaVoteFact, summarizeVoteGroups } from './votes.js';

describe('planTableCounts', () => {
  it('derives every table, its key and the removable parents from the schema (pins the set)', () => {
    const plans = planTableCounts();
    expect(plans.map((plan) => plan.table)).toEqual([
      'bill_actions',
      'bill_versions',
      'bills',
      'digest_issues',
      'districts',
      'ingest_runs',
      'legislative_sessions',
      'legislator_identifiers',
      'legislators',
      'magic_link_tokens',
      'page_view_log_files',
      'page_views_daily',
      'sends',
      'sponsorships',
      'subscriber_districts',
      'subscribers',
      'summaries',
      'terms',
      'vote_positions',
      'votes',
    ]);
    const withParents = plans
      .filter((plan) => plan.removableParents.length > 0)
      .map((plan) => [plan.table, plan.removableParents.map((parent) => parent.parentTable)]);
    expect(withParents).toEqual([
      ['summaries', ['bill_versions', 'votes']],
      ['vote_positions', ['votes']],
    ]);
    expect(plans.find((plan) => plan.table === 'legislator_identifiers')?.primaryKey).toEqual([
      'legislator_id',
      'scheme',
    ]);
    expect(plans.find((plan) => plan.table === 'votes')).toMatchObject({
      primaryKey: ['id'],
      removable: true,
    });
    expect(plans.find((plan) => plan.table === 'bills')?.removable).toBe(false);
  });
});

describe('bulkCsvUrlOf', () => {
  it('reads the csv download and tolerates anything malformed', () => {
    expect(
      bulkCsvUrlOf({
        downloads: [
          { data_type: 'json', url: 'https://data.openstates.org/json.zip' },
          { data_type: 'csv', url: 'https://data.openstates.org/csv.zip' },
        ],
      }),
    ).toBe('https://data.openstates.org/csv.zip');
    expect(bulkCsvUrlOf({ downloads: [] })).toBeNull();
    expect(bulkCsvUrlOf({ downloads: 'nope' })).toBeNull();
    expect(bulkCsvUrlOf({ downloads: [7, { data_type: 'csv' }] })).toBeNull();
    expect(bulkCsvUrlOf(null)).toBeNull();
    expect(bulkCsvUrlOf('text')).toBeNull();
  });
});

describe('summarizeSeats', () => {
  it('counts seats, filled seats, vacancies and overfull districts per chamber', () => {
    expect(
      summarizeSeats([
        { chamber: 'house', code: 'IN-HD-01', holders: 1 },
        { chamber: 'house', code: 'IN-HD-02', holders: 0 },
        { chamber: 'house', code: 'IN-HD-03', holders: 2 },
        { chamber: 'senate', code: 'IN-SD-01', holders: 1 },
      ]),
    ).toEqual([
      {
        chamber: 'house',
        seats: 3,
        filled: 2,
        vacantDistricts: ['IN-HD-02'],
        overfullDistricts: ['IN-HD-03'],
      },
      { chamber: 'senate', seats: 1, filled: 1, vacantDistricts: [], overfullDistricts: [] },
    ]);
  });
});

function fact(overrides: Partial<QaVoteFact> = {}): QaVoteFact {
  return {
    level: 'state',
    source: 'openstates',
    chamber: 'house',
    session: '2026',
    congressSession: null,
    sourceId: 'in:2026:house:rc:1',
    hasBill: true,
    motionKind: 'passage',
    positions: 100,
    unresolvedPositions: 0,
    countedTotal: 100,
    seatedIndianaMembers: null,
    sourceUpdatedAt: null,
    ...overrides,
  };
}

describe('summarizeVoteGroups', () => {
  it('groups live votes, counts anomalies with examples, and adds the removed counts', () => {
    const groups = summarizeVoteGroups(
      [
        fact(),
        fact({ sourceId: 'in:2026:house:rc:3', positions: 0, countedTotal: 0 }),
        fact({ sourceId: 'in:2026:house:rc:2', positions: 99, unresolvedPositions: 2 }),
        fact({
          level: 'federal',
          source: 'congress_gov',
          session: '119',
          congressSession: 1,
          sourceId: '119-1-2',
          hasBill: false,
          motionKind: null,
          positions: 9,
          countedTotal: 380,
          seatedIndianaMembers: 9,
          sourceUpdatedAt: null,
        }),
        fact({
          level: 'federal',
          source: 'congress_gov',
          session: '119',
          congressSession: 1,
          sourceId: '119-1-3',
          positions: 8,
          countedTotal: 430,
          seatedIndianaMembers: 9,
          sourceUpdatedAt: '2026-04-16T13:50:02.000Z',
        }),
      ],
      [
        {
          source: 'openstates',
          chamber: 'house',
          session: '2026',
          congressSession: null,
          removed: 4,
        },
        {
          source: 'openstates',
          chamber: 'senate',
          session: '2026',
          congressSession: null,
          removed: 1,
        },
      ],
    );
    expect(groups.map((group) => [group.source, group.chamber, group.session])).toEqual([
      ['congress_gov', 'house', '119'],
      ['openstates', 'house', '2026'],
      ['openstates', 'senate', '2026'],
    ]);
    const [house119, indianaHouse, indianaSenate] = groups;
    expect(house119).toMatchObject({
      votes: 2,
      withoutBill: 1,
      withoutBillByMotionKind: { [NO_MOTION_KIND]: 1 },
      positions: 17,
      positionCountMismatches: 1,
      clerkSourced: 1,
      implausibleTallies: 1,
      latestSourceUpdate: '2026-04-16T13:50:02.000Z',
      examples: {
        withoutPositions: [],
        positionCountMismatches: ['119-1-3'],
        implausibleTallies: ['119-1-2'],
      },
    });
    expect(indianaHouse).toMatchObject({
      votes: 3,
      removedVotes: 4,
      positions: 199,
      unresolvedPositions: 2,
      votesWithoutPositions: 1,
      // rc:2 has 99 positions for a counted total of 100.
      positionCountMismatches: 1,
      clerkSourced: 0,
      implausibleTallies: 0,
      examples: {
        withoutPositions: ['in:2026:house:rc:3'],
        positionCountMismatches: ['in:2026:house:rc:2'],
        implausibleTallies: [],
      },
    });
    // A group with only removed votes still reports them.
    expect(indianaSenate).toMatchObject({ votes: 0, removedVotes: 1, positions: 0 });
  });

  it('keeps 25 examples per anomaly, in code-unit order', () => {
    const facts = Array.from({ length: 30 }, (_, index) =>
      fact({ sourceId: `in:2026:house:rc:${String(index).padStart(2, '0')}`, positions: 0 }),
    );
    const [group] = summarizeVoteGroups(facts, []);
    expect(group?.examples.withoutPositions).toHaveLength(25);
    expect(group?.examples.withoutPositions[0]).toBe('in:2026:house:rc:00');
  });
});

describe('sortUnresolvedNames', () => {
  it('orders by rows descending, then name', () => {
    const name = (printed: string, rows: number) => ({
      source: 'openstates' as const,
      session: '2026',
      chamber: 'house' as const,
      name: printed,
      rows,
      parents: rows,
    });
    expect(
      sortUnresolvedNames([name('b', 1), name('a', 1), name('c', 5)]).map((entry) => entry.name),
    ).toEqual(['c', 'a', 'b']);
  });
});

describe('summarizeSpeakerCredits', () => {
  it('keeps presiding-officer names only and groups by session and chamber', () => {
    expect(
      summarizeSpeakerCredits([
        {
          session: '2026',
          chamber: 'house',
          voterName: 'Mr. Speaker',
          legislatorId: 'h',
          legislatorName: 'Todd Huston',
          positions: 380,
        },
        {
          session: '2026',
          chamber: 'house',
          voterName: 'Mr. Speaker',
          legislatorId: null,
          legislatorName: null,
          positions: 2,
        },
        {
          session: '2026',
          chamber: 'house',
          voterName: 'Speakerman',
          legislatorId: 'x',
          legislatorName: 'Pat Speakerman',
          positions: 9,
        },
        {
          session: '2026',
          chamber: 'senate',
          voterName: 'Mr. Speaker',
          legislatorId: 's',
          legislatorName: 'A Senator',
          positions: 1,
        },
      ]),
    ).toEqual([
      {
        session: '2026',
        chamber: 'house',
        positions: 382,
        unresolved: 2,
        legislators: [{ legislatorId: 'h', name: 'Todd Huston', votes: 380 }],
      },
    ]);
  });
});

describe('readRunCounts', () => {
  it('reads known keys, defaults missing ones to 0 and tolerates junk', () => {
    expect(readRunCounts({ fetched: 3, failed: 1, failedByKind: { x: 1 }, votesMoved: 2 })).toEqual(
      {
        fetched: 3,
        inserted: 0,
        updated: 0,
        unchanged: 0,
        restored: 0,
        removed: 0,
        skipped: 0,
        failed: 1,
        failedByKind: { x: 1 },
        holdsExpired: 0,
        holdsExpiredOldestAt: null,
        votesMoved: 2,
      },
    );
    expect(
      readRunCounts({ holdsExpired: 2, holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z' }),
    ).toMatchObject({ holdsExpired: 2, holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z' });
    expect(readRunCounts({ holdsExpired: 1, holdsExpiredOldestAt: 'soon' })).toMatchObject({
      holdsExpired: 1,
      holdsExpiredOldestAt: null,
    });
    expect(readRunCounts({ fetched: 'many', failedByKind: 'x' })).toMatchObject({
      fetched: 0,
      failedByKind: {},
    });
    expect(readRunCounts(null)).toMatchObject({ fetched: 0 });
  });
});

describe('summarizeScopeRuns', () => {
  const index: SourceUpdateIndex = {
    legislators: new Map([['openstates', '2026-04-04T00:45:56.497Z']]),
    bills: new Map([[JSON.stringify(['openstates', '2026']), '2026-10-01T08:14:16.284Z']]),
    votes: [],
  };
  const run = (overrides: Partial<QaRunRow>): QaRunRow => ({
    source: 'openstates',
    scope: 'indiana:bills:2026',
    status: 'succeeded',
    startedAt: '2026-10-01T00:00:00.000Z',
    finishedAt: '2026-10-01T00:05:00.000Z',
    since: null,
    watermark: null,
    sourceModifiedAt: null,
    error: null,
    counts: {},
    ...overrides,
  });

  it('applies the store semantics per scope and sums votesMoved over every run', () => {
    const [summary] = summarizeScopeRuns(
      [
        run({
          startedAt: '2026-09-30T00:00:00.000Z',
          watermark: '2026-09-30T00:00:00.000Z',
          counts: { votesMoved: 1 },
        }),
        run({
          startedAt: '2026-10-01T00:00:00.000Z',
          since: '2026-09-29T00:00:00.000Z',
          watermark: null,
        }),
        run({
          startedAt: '2026-10-01T06:00:00.000Z',
          status: 'failed',
          error: 'X: boom',
          counts: { votesMoved: 2, failed: 1 },
        }),
      ],
      new Date('2026-10-02T00:00:00Z'),
      index,
    );
    expect(summary).toMatchObject({
      latest: { status: 'failed', error: 'X: boom', counts: { failed: 1 } },
      lastSucceededAt: '2026-10-01T00:00:00.000Z',
      watermark: '2026-09-30T00:00:00.000Z',
      lastFullPassAt: '2026-09-30T00:00:00.000Z',
      latestSourceUpdateSeen: '2026-10-01T08:14:16.284Z',
      votesMovedTotal: 3,
      staleRunning: 0,
    });
  });

  it('counts running rows older than 6 h as stale, and uses source_modified_at for indiana:sessions', () => {
    const summaries = summarizeScopeRuns(
      [
        run({ scope: 'indiana:sessions', sourceModifiedAt: '2026-10-01T08:18:12.085Z' }),
        run({
          scope: 'federal:bills:119',
          source: 'congress_gov',
          status: 'running',
          startedAt: '2026-10-01T17:59:59.999Z',
        }),
      ],
      new Date('2026-10-02T00:00:00Z'),
      index,
    );
    expect(summaries.map((summary) => summary.scope)).toEqual([
      'federal:bills:119',
      'indiana:sessions',
    ]);
    expect(summaries[0]?.staleRunning).toBe(1);
    expect(summaries[1]?.latestSourceUpdateSeen).toBe('2026-10-01T08:18:12.085Z');
  });

  it('keeps an expiry on record until a later succeeded run re-covers it (M1-12 AC10)', () => {
    const expiry = run({
      scope: 'senate:votes:119-2',
      source: 'senate_gov',
      startedAt: '2026-09-27T12:00:00.000Z',
      since: '2026-09-25T00:00:00.000Z',
      counts: { failed: 1, holdsExpired: 1, holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z' },
    });
    const clean = run({
      scope: 'senate:votes:119-2',
      source: 'senate_gov',
      startedAt: '2026-09-28T12:00:00.000Z',
      since: '2026-09-26T00:00:00.000Z',
    });
    const [onRecord] = summarizeScopeRuns([expiry, clean], new Date('2026-10-01T00:00:00Z'), index);
    expect(onRecord?.latest.counts.holdsExpired).toBe(0);
    expect(onRecord?.unresolvedExpiredHolds).toEqual({
      count: 1,
      oldestAt: '2026-09-20T04:00:00.000Z',
    });
    const fullPass = run({
      scope: 'senate:votes:119-2',
      source: 'senate_gov',
      startedAt: '2026-10-01T12:00:00.000Z',
      since: null,
    });
    const [cleared] = summarizeScopeRuns(
      [expiry, clean, fullPass],
      new Date('2026-10-02T00:00:00Z'),
      index,
    );
    expect(cleared?.unresolvedExpiredHolds).toEqual({ count: 0, oldestAt: null });
  });
});

describe('findMissingFederalIdentifiers', () => {
  it('requires bioguide of everyone and lis of senators', () => {
    expect(
      findMissingFederalIdentifiers([
        { name: 'Rep', chamber: 'house', bioguide: 'B000001', lis: null },
        { name: 'Sen', chamber: 'senate', bioguide: 'Y000064', lis: null },
        { name: 'Ghost', chamber: 'senate', bioguide: null, lis: null },
      ]),
    ).toEqual([
      { name: 'Sen', chamber: 'senate', missing: ['lis'] },
      { name: 'Ghost', chamber: 'senate', missing: ['bioguide', 'lis'] },
    ]);
  });
});

describe('summarizeVoterChamberMismatches (M2-14)', () => {
  const row = {
    session: '2026',
    chamber: 'senate' as const,
    voterName: 'Johnson',
    legislatorSlug: 'blake-johnson',
    legislatorName: 'Blake Johnson',
    hasLiveTerms: true,
    positions: 301,
    votes: 301,
  };

  it('derives the kind from live terms: terms elsewhere → not-seated, none at all → no-terms', () => {
    expect(
      summarizeVoterChamberMismatches([
        row,
        { ...row, voterName: 'Zay', legislatorSlug: 'andy-zay', hasLiveTerms: false },
      ]).map((entry) => [entry.legislatorSlug, entry.kind]),
    ).toEqual([
      ['blake-johnson', 'not-seated'],
      ['andy-zay', 'no-terms'],
    ]);
  });

  it('sorts by kind (not-seated first), session, chamber, voter name, slug', () => {
    const rows = [
      { ...row, voterName: 'Zay', legislatorSlug: 'andy-zay', hasLiveTerms: false },
      { ...row, session: '2026', chamber: 'house' as const, voterName: 'Johnson' },
      { ...row, voterName: 'Johnson', legislatorSlug: 'z-johnson' },
      { ...row, session: '2025' },
      row,
    ];
    expect(
      summarizeVoterChamberMismatches(rows).map((entry) =>
        [entry.kind, entry.session, entry.chamber, entry.voterName, entry.legislatorSlug].join(' '),
      ),
    ).toEqual([
      'not-seated 2025 senate Johnson blake-johnson',
      'not-seated 2026 house Johnson blake-johnson',
      'not-seated 2026 senate Johnson blake-johnson',
      'not-seated 2026 senate Johnson z-johnson',
      'no-terms 2026 senate Zay andy-zay',
    ]);
  });

  it('keeps the counts and an empty input is empty', () => {
    expect(summarizeVoterChamberMismatches([row])).toEqual([
      {
        session: '2026',
        chamber: 'senate',
        voterName: 'Johnson',
        legislatorSlug: 'blake-johnson',
        legislatorName: 'Blake Johnson',
        kind: 'not-seated',
        positions: 301,
        votes: 301,
      },
    ]);
    expect(summarizeVoterChamberMismatches([])).toEqual([]);
  });
});

describe('summarizeOpenFirstTermSeatings (M2-17)', () => {
  const row = {
    session: '2026',
    chamber: 'senate' as const,
    legislatorSlug: 'tyler-johnson',
    legislatorName: 'Tyler Johnson',
    termStartOn: '2026-11-04',
    termStartSource: 'derived' as const,
    positions: 50,
    votes: 1,
    earliestVotedOn: '2026-01-14',
    latestVotedOn: '2026-01-14',
  };

  it('maps every field through unchanged', () => {
    expect(summarizeOpenFirstTermSeatings([row])).toEqual([row]);
  });

  it('sorts by session, chamber, slug, then term start (code-unit order), without mutating the input', () => {
    const rows = [
      { ...row, legislatorSlug: 'b-person' },
      { ...row, chamber: 'house' as const, legislatorSlug: 'z-person' },
      { ...row, session: '2025', legislatorSlug: 'y-person' },
      {
        ...row,
        legislatorSlug: 'a-person',
        termStartOn: '2026-12-01',
        termStartSource: 'published' as const,
      },
      { ...row, legislatorSlug: 'a-person' },
    ];
    const snapshot = structuredClone(rows);
    expect(
      summarizeOpenFirstTermSeatings(rows).map((entry) => [
        entry.session,
        entry.chamber,
        entry.legislatorSlug,
        entry.termStartOn,
      ]),
    ).toEqual([
      ['2025', 'senate', 'y-person', '2026-11-04'],
      ['2026', 'house', 'z-person', '2026-11-04'],
      ['2026', 'senate', 'a-person', '2026-11-04'],
      ['2026', 'senate', 'a-person', '2026-12-01'],
      ['2026', 'senate', 'b-person', '2026-11-04'],
    ]);
    expect(rows).toEqual(snapshot);
  });

  it('an empty set summarises to empty', () => {
    expect(summarizeOpenFirstTermSeatings([])).toEqual([]);
  });
});
