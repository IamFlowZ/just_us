import { describe, expect, it } from 'vitest';
import { evaluateQaChecks } from './evaluate-qa-checks.js';
import { QA_CHECK_IDS, type QaReport, type QaUnresolvedName } from './qa-report.js';
import {
  QA_TEXT_LIST_LIMIT,
  REMOVED_INCLUDES_REKEYS_NOTE,
  renderQaReport,
} from './render-qa-report.js';
import { digestCoverage, healthySections, scopeRuns } from './testing/qa-report-builders.js';

function report(overrides: Partial<QaReport> = {}): QaReport {
  const sections = healthySections();
  return { ...sections, checks: evaluateQaChecks(sections), ...overrides };
}

const SECTION_TITLES = [
  'CHECKS',
  'TABLES',
  'INGEST RUNS',
  'SESSIONS',
  'ROSTER',
  'BILLS',
  'DIGESTS',
  'VOTES',
  'UNRESOLVED VOTERS',
  'UNRESOLVED SPONSORS',
  'PRESIDING OFFICER',
  'VOTER CHAMBER',
  'OPEN FIRST TERM',
  'REMOVALS',
  'IDENTITY',
] as const;

describe('renderQaReport', () => {
  it('prints the header and every section in report order', () => {
    const text = renderQaReport(report());
    expect(text.split('\n')[0]).toBe(
      'just qa: data-quality report at 2026-10-02T00:00:00.000Z (schema version 1)',
    );
    const positions = SECTION_TITLES.map((title) => text.split('\n').indexOf(title));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((left, right) => left - right));
  });

  it('prints digest coverage per session, its anomalies and summary provenance (M2-11)', () => {
    const text = renderQaReport(report());
    expect(text).toContain('summaries by generator: crs 1,386, lsa 871; not official text 0');
    expect(text).toMatch(/2026\s+759\s+697\s+62\s+62\s+176\s+174\s+0\s+0\s+0\s*$/m);
    const withAnomaly = renderQaReport(
      report({
        digests: [
          {
            session: '2026',
            eligibleBills: 759,
            eligibleWithCurrentDigest: 696,
            eligibleWithoutSourceDigest: 62,
            vehicleBillsWithoutSourceDigest: 62,
            resolutions: 176,
            resolutionsWithCurrentDigest: 174,
            sourceDigestNotCurrent: 1,
            sourceDigestDeferred: 0,
            multipleCurrentDigests: 0,
            examples: {
              sourceDigestNotCurrent: ['HB 1001'],
              sourceDigestDeferred: [],
              multipleCurrentDigests: [],
              nonVehicleWithoutSourceDigest: [],
            },
          },
        ],
      }),
    );
    expect(withAnomaly).toContain('  2026 not current: HB 1001');
  });

  it('prints a deferred column and the deferred bills (M2-13)', () => {
    const lines = renderQaReport(
      report({
        digests: [
          digestCoverage({
            sourceDigestNotCurrent: 1,
            sourceDigestDeferred: 2,
            examples: {
              sourceDigestNotCurrent: ['HB 1001'],
              sourceDigestDeferred: ['HB 1999', 'SB 9'],
              multipleCurrentDigests: [],
              nonVehicleWithoutSourceDigest: [],
            },
          }),
        ],
      }),
    ).split('\n');
    const header = lines.find((line) => line.includes('not current') && line.includes('session'));
    expect(header).toMatch(/not current\s+deferred\s+several current\s*$/);
    expect(
      lines.some((line) => /^\s*2026\s+759\s+697\s+62\s+62\s+176\s+174\s+1\s+2\s+0\s*$/.test(line)),
    ).toBe(true);
    expect(lines).toContain('  2026 deferred (no version yet): HB 1999, SB 9');
    expect(lines.indexOf('  2026 not current: HB 1001')).toBeLessThan(
      lines.indexOf('  2026 deferred (no version yet): HB 1999, SB 9'),
    );
  });

  it('prints the VOTER CHAMBER entries, or (none) (M2-14)', () => {
    const lines = renderQaReport(report()).split('\n');
    expect(lines[lines.indexOf('VOTER CHAMBER') + 1]).toBe('  (none)');
    const text = renderQaReport(
      report({
        voterChamberMismatches: [
          {
            session: '2026',
            chamber: 'senate',
            voterName: 'Johnson',
            legislatorSlug: 'blake-johnson',
            legislatorName: 'Blake Johnson',
            kind: 'not-seated',
            positions: 1_301,
            votes: 301,
          },
        ],
      }),
    );
    expect(text).toContain(
      "  not-seated 2026 senate: 'Johnson' → blake-johnson (Blake Johnson): 1,301 positions on 301 votes",
    );
  });

  it('prints every check with its status, observation and rule', () => {
    const text = renderQaReport(report());
    expect(text).toContain('PASS    latest-runs-succeeded');
    expect(text).toContain('indiana-voters-resolved           0.000% (0 of 53,732 live positions)');
  });

  it('notes under TABLES that `removed` includes one-time re-keys', () => {
    const text = renderQaReport(
      report({
        tables: [
          {
            table: 'vote_positions',
            total: 59_816,
            removed: 12,
            hiddenUnderRemovedParent: 3,
            live: 59_801,
            digest: 'abc',
          },
        ],
      }),
    );
    expect(text).toContain(`note: ${REMOVED_INCLUDES_REKEYS_NOTE}`);
    expect(text).toMatch(/vote_positions\s+59,816\s+59,801\s+12\s+3\s+abc/);
  });

  it('formats numbers en-US and prints a dash for a column that does not apply', () => {
    const text = renderQaReport(
      report({
        tables: [
          {
            table: 'bills',
            total: 2_777,
            removed: null,
            hiddenUnderRemovedParent: null,
            live: 2_777,
            digest: 'd',
          },
        ],
      }),
    );
    expect(text).toMatch(/bills\s+2,777\s+2,777\s+—\s+—\s+d/);
  });

  it(`cuts a long list at ${QA_TEXT_LIST_LIMIT} lines with '… and N more' (the JSON keeps everything)`, () => {
    const voters: QaUnresolvedName[] = Array.from(
      { length: QA_TEXT_LIST_LIMIT + 7 },
      (_, index) => ({
        source: 'openstates',
        session: '2026',
        chamber: 'house',
        name: `Voter ${String(index).padStart(2, '0')}`,
        rows: 1,
        parents: 1,
      }),
    );
    const full = report();
    const text = renderQaReport({ ...full, unresolved: { ...full.unresolved, voters } });
    expect(text).toContain('Voter 24');
    expect(text).not.toContain('Voter 25');
    expect(text).toContain('… and 7 more');
  });

  it('lists federal votes without a bill by motion kind and the anomaly examples', () => {
    const full = report();
    const text = renderQaReport({
      ...full,
      votes: [
        {
          ...full.votes[0],
          source: 'senate_gov',
          chamber: 'senate',
          session: '119',
          congressSession: 2,
          votes: 2,
          removedVotes: 0,
          withoutBill: 1,
          withoutBillByMotionKind: { nomination: 1 },
          positions: 4,
          unresolvedPositions: 0,
          votesWithoutPositions: 0,
          positionCountMismatches: 1,
          clerkSourced: 0,
          implausibleTallies: 0,
          latestSourceUpdate: null,
          examples: {
            withoutPositions: [],
            positionCountMismatches: ['119-2-00241'],
            implausibleTallies: [],
          },
        },
      ],
    });
    expect(text).toContain('senate_gov senate 119-2 without a bill: nomination 1');
    expect(text).toContain('senate_gov senate 119-2 positionCountMismatches: 119-2-00241');
  });

  it('shows the expired holds still on record on the runs line (M1-12)', () => {
    const none = renderQaReport(report());
    expect(none).toContain('holds expired 0; expired holds on record 0; votes moved');
    const onRecord = renderQaReport(
      report({
        runs: [
          scopeRuns({
            unresolvedExpiredHolds: { count: 2, oldestAt: '2026-09-20T04:00:00.000Z' },
          }),
        ],
      }),
    );
    expect(onRecord).toContain(
      'holds expired 0; expired holds on record 2 since 2026-09-20T04:00:00.000Z; votes moved',
    );
  });

  it('prints (none) for an empty section and never an address-shaped field', () => {
    const text = renderQaReport(report({ removals: [] }));
    expect(text).toMatch(/REMOVALS\n {2}table/);
    expect(text).not.toMatch(/address|zip|latitude|longitude/i);
  });
});

describe('VOTER CHAMBER section (M2-14, adversarial)', () => {
  const NOT_SEATED = {
    session: '2026',
    chamber: 'senate',
    voterName: 'Johnson',
    legislatorSlug: 'blake-johnson',
    legislatorName: 'Blake Johnson',
    kind: 'not-seated',
    positions: 301,
    votes: 301,
  } as const;
  const NO_TERMS = {
    ...NOT_SEATED,
    voterName: 'Zay',
    legislatorSlug: 'andy-zay',
    legislatorName: 'Andy Zay',
    kind: 'no-terms',
    positions: 1,
    votes: 1,
  } as const;

  function sectionAndCheck(mismatches: QaReport['voterChamberMismatches']) {
    const sections = { ...healthySections(), voterChamberMismatches: mismatches };
    const full = report({ ...sections, checks: evaluateQaChecks(sections) });
    const lines = renderQaReport(full).split('\n');
    const start = lines.indexOf('VOTER CHAMBER');
    const end = lines.indexOf('OPEN FIRST TERM');
    return {
      section: lines.slice(start + 1, end).filter((line) => line.trim().length > 0),
      check: full.checks.find((entry) => entry.id === 'indiana-voter-chamber-mismatch'),
      count: full.checks.length,
    };
  }

  it('pass: empty section, every check', () => {
    const result = sectionAndCheck([]);
    expect(result.check?.status).toBe('pass');
    expect(result.count).toBe(QA_CHECK_IDS.length);
    expect(result.section.join('\n')).not.toContain('Johnson');
  });

  it('warn: only no-terms rows', () => {
    const result = sectionAndCheck([NO_TERMS]);
    expect(result.check?.status).toBe('warn');
    expect(result.section).toHaveLength(1);
    expect(result.section[0]).toContain(
      "no-terms 2026 senate: 'Zay' → andy-zay (Andy Zay): 1 positions on 1 votes",
    );
  });

  it('fail: any not-seated row, with thousands separators', () => {
    const result = sectionAndCheck([NOT_SEATED, NO_TERMS]);
    expect(result.check?.status).toBe('fail');
    expect(result.section).toHaveLength(2);
    expect(result.section[0]).toContain('not-seated 2026 senate');
    expect(result.section[0]).toContain('301 positions on 301 votes');
  });
});

describe('OPEN FIRST TERM section (M2-17)', () => {
  const SEATING = {
    session: '2026',
    chamber: 'senate',
    legislatorSlug: 'tyler-johnson',
    legislatorName: 'Tyler Johnson',
    termStartOn: '2026-11-04',
    termStartSource: 'derived',
    positions: 50,
    votes: 1,
    earliestVotedOn: '2026-01-14',
    latestVotedOn: '2026-01-14',
  } as const;

  function sectionAndCheck(overrides: Partial<QaReport>) {
    const sections = { ...healthySections(), ...overrides };
    const full = report({ ...sections, checks: evaluateQaChecks(sections) });
    const lines = renderQaReport(full).split('\n');
    return {
      section: lines
        .slice(lines.indexOf('OPEN FIRST TERM') + 1, lines.indexOf('REMOVALS'))
        .filter((line) => line.trim().length > 0),
      check: full.checks.find((entry) => entry.id === 'indiana-open-first-term-seating'),
      text: lines.join('\n'),
    };
  }

  it('none: only the open-term header line, and a passing check line', () => {
    const result = sectionAndCheck({});
    expect(result.section).toEqual(['  open Indiana terms: 150 published starts, 0 derived']);
    expect(result.check?.status).toBe('pass');
    expect(result.text).toContain('PASS    indiana-open-first-term-seating');
  });

  it('one line per group, singular vote, the term start and its source', () => {
    const result = sectionAndCheck({
      openFirstTermSeatings: [
        SEATING,
        {
          ...SEATING,
          chamber: 'house',
          legislatorSlug: 'ann-vermilion',
          legislatorName: 'Ann Vermilion',
          termStartOn: '2026-02-01',
          termStartSource: 'published',
          positions: 1_204,
          votes: 12,
          latestVotedOn: '2026-01-29',
        },
      ],
      indianaOpenTermStarts: { published: 146, derived: 4 },
    });
    expect(result.section).toEqual([
      '  open Indiana terms: 146 published starts, 4 derived',
      '  2026 senate: tyler-johnson (Tyler Johnson): 50 positions on 1 vote, 2026-01-14..2026-01-14; first term starts 2026-11-04 (derived)',
      '  2026 house: ann-vermilion (Ann Vermilion): 1,204 positions on 12 votes, 2026-01-14..2026-01-29; first term starts 2026-02-01 (published)',
    ]);
    expect(result.check?.status).toBe('warn');
    expect(result.text).toContain('WARN    indiana-open-first-term-seating');
  });
});

describe('BILLS section: latest-action drift lines (M2-18 U1)', () => {
  it('prints one line per source after the bill table, with examples when drifted', () => {
    const lines = renderQaReport(
      report({
        latestActionDrift: [
          {
            source: 'openstates',
            billsWithLiveActions: 935,
            drifted: 62,
            exampleSlugs: ['hb-1001-2026', 'hb-1003-2026'],
          },
          { source: 'congress_gov', billsWithLiveActions: 2_993, drifted: 0, exampleSlugs: [] },
        ],
      }),
    ).split('\n');
    const start = lines.indexOf('BILLS');
    const end = lines.indexOf('DIGESTS');
    const section = lines.slice(start, end);
    expect(section).toContain(
      '  latest-action drift openstates: 62 of 935 bills with live actions (hb-1001-2026, hb-1003-2026)',
    );
    expect(section).toContain(
      '  latest-action drift congress_gov: 0 of 2,993 bills with live actions',
    );
  });
});
