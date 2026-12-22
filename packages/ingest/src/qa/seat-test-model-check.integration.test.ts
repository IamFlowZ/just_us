/**
 * M2-21 tester: the TypeScript seat tests (the resolver's `heldSeatOn` and `heldSeatOnWithOpenFirstTerm`)
 * are the model; the two QA checks read in Postgres are the system under test. Every combination of an
 * adversarial term set and a vote date must land in exactly the set the model predicts: strict seat (in
 * neither check), allowance seating (open-first-term-seating only), or mismatch (voter-chamber-mismatch
 * only). One legislator and one position per (term set, date), so set membership is read by slug.
 */
import {
  districts,
  legislativeSessions,
  legislators,
  seedAll,
  type TermDateSource,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import {
  heldSeatOn,
  heldSeatOnWithOpenFirstTerm,
  type VoterDirectoryEntry,
  type VoterDirectoryTerm,
} from '../indiana/resolve/voter-directory.js';
import { collectQaReport } from './collect-qa-report.js';

const database = useIsolatedTestDatabase();
const NOW = Date.parse('2026-12-21T12:00:00Z');
const REMOVED_AT = new Date('2026-12-20T00:00:00Z');

interface ScenarioTerm {
  readonly chamber: 'house' | 'senate';
  readonly districtCode: string;
  readonly startOn: string;
  readonly endOn: string | null;
  readonly startSource: TermDateSource;
  readonly removed?: boolean;
}

interface Scenario {
  readonly name: string;
  readonly terms: readonly ScenarioTerm[];
  readonly voteChamber: 'house' | 'senate';
}

const sd = (
  startOn: string,
  endOn: string | null,
  startSource: TermDateSource,
  districtCode = 'IN-SD-17',
  removed = false,
): ScenarioTerm => ({ chamber: 'senate', districtCode, startOn, endOn, startSource, removed });
const hd = (
  startOn: string,
  endOn: string | null,
  startSource: TermDateSource,
  removed = false,
): ScenarioTerm => ({
  chamber: 'house',
  districtCode: 'IN-HD-41',
  startOn,
  endOn,
  startSource,
  removed,
});

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'same-day earliest, one published one derived, same chamber, open',
    voteChamber: 'senate',
    terms: [sd('2026-02-01', null, 'published'), sd('2026-02-01', null, 'derived', 'IN-SD-41')],
  },
  {
    name: 'same-day earliest, published and derived, derived closed',
    voteChamber: 'senate',
    terms: [
      sd('2026-02-01', null, 'published'),
      sd('2026-02-01', '2026-06-30', 'derived', 'IN-SD-41'),
    ],
  },
  {
    name: 'published earliest then a later derived term',
    voteChamber: 'senate',
    terms: [sd('2025-11-18', '2026-11-03', 'published'), sd('2026-11-04', null, 'derived')],
  },
  {
    name: 'derived earliest then a later published term',
    voteChamber: 'senate',
    terms: [sd('2025-11-18', '2026-11-03', 'derived'), sd('2026-11-04', null, 'published')],
  },
  {
    name: 'only published terms',
    voteChamber: 'senate',
    terms: [sd('2025-11-18', '2026-11-03', 'published'), sd('2026-11-04', null, 'published')],
  },
  {
    name: 'derived earliest open',
    voteChamber: 'senate',
    terms: [sd('2026-11-04', null, 'derived')],
  },
  {
    name: 'derived earliest closed',
    voteChamber: 'senate',
    terms: [sd('2026-11-04', '2027-01-01', 'derived')],
  },
  {
    name: 'earliest derived term is in the other chamber',
    voteChamber: 'senate',
    terms: [hd('2025-11-18', '2026-11-03', 'derived'), sd('2026-11-04', null, 'derived')],
  },
  {
    name: 'earliest derived term is in the vote chamber, later term in the other',
    voteChamber: 'senate',
    terms: [sd('2025-11-18', '2026-11-03', 'derived'), hd('2026-11-04', null, 'derived')],
  },
  {
    name: 'removed earlier derived row does not set the earliest start',
    voteChamber: 'senate',
    terms: [
      sd('2025-11-18', null, 'derived', 'IN-SD-17', true),
      sd('2026-11-04', null, 'published'),
    ],
  },
  {
    name: 'removed earlier published row leaves a derived live earliest',
    voteChamber: 'senate',
    terms: [
      sd('2025-11-18', null, 'published', 'IN-SD-17', true),
      sd('2026-11-04', null, 'derived'),
    ],
  },
  { name: 'no terms at all (hydrated former member)', voteChamber: 'senate', terms: [] },
  {
    name: 'only removed terms',
    voteChamber: 'senate',
    terms: [sd('2025-11-18', null, 'derived', 'IN-SD-17', true)],
  },
];

/** Day before, on and after the boundaries of every term above. */
const VOTE_DATES = [
  '2025-11-17',
  '2025-11-18',
  '2026-01-31',
  '2026-02-01',
  '2026-06-30',
  '2026-07-01',
  '2026-11-03',
  '2026-11-04',
  '2027-01-01',
  '2027-01-02',
] as const;

type Category = 'strict' | 'allowance' | 'mismatch';

function modelCategory(scenario: Scenario, votedOn: string): Category {
  const liveTerms: readonly VoterDirectoryTerm[] = scenario.terms
    .filter((term) => term.removed !== true)
    .map((term) => ({
      chamber: term.chamber,
      startOn: term.startOn,
      endOn: term.endOn,
      startSource: term.startSource,
    }));
  const entry: VoterDirectoryEntry = {
    legislatorId: 'x',
    personIds: ['x'],
    displayName: 'x',
    givenName: null,
    familyName: null,
    otherNames: [],
    chambers: [],
    terms: liveTerms,
    slug: null,
  };
  if (heldSeatOn(entry, scenario.voteChamber, votedOn)) {
    return 'strict';
  }
  return heldSeatOnWithOpenFirstTerm(entry, scenario.voteChamber, votedOn)
    ? 'allowance'
    : 'mismatch';
}

/** The looked-up or inserted value, or a thrown error naming what was missing. */
function found<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`seat-test model check: no ${what}`);
  }
  return value;
}

describe('QA seat checks agree with the resolver model (M2-21)', () => {
  const expected = new Map<string, { category: Category; hasLiveTerms: boolean; label: string }>();
  let report: Awaited<ReturnType<typeof collectQaReport>>;

  beforeAll(async () => {
    await seedAll(database.db);
    const [session] = await database.db
      .select({ id: legislativeSessions.id })
      .from(legislativeSessions)
      .where(
        and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2026')),
      );
    const sessionId = found(session?.id, 'the state 2026 session (seedAll)');
    const districtIds = new Map(
      (await database.db.select({ id: districts.id, code: districts.code }).from(districts)).map(
        (row) => [row.code, row.id] as const,
      ),
    );
    let counter = 0;
    for (const scenario of SCENARIOS) {
      for (const votedOn of VOTE_DATES) {
        counter += 1;
        const slug = `model-${counter}`;
        const [person] = await database.db
          .insert(legislators)
          .values({
            level: 'state',
            source: 'openstates',
            sourceId: `ocd-person/00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
            slug,
            displayName: `Model ${counter}`,
            isActive: true,
          })
          .returning({ id: legislators.id });
        const legislatorId = found(person?.id, `the inserted legislator ${slug}`);
        for (const term of scenario.terms) {
          await database.db.insert(terms).values({
            legislatorId,
            districtId: found(
              districtIds.get(term.districtCode),
              `district ${term.districtCode} (seedAll)`,
            ),
            chamber: term.chamber,
            startOn: term.startOn,
            endOn: term.endOn,
            startSource: term.startSource,
            sourceRef: 'openstates:current_role',
            removedAt: term.removed === true ? REMOVED_AT : null,
          });
        }
        const [vote] = await database.db
          .insert(votes)
          .values({
            level: 'state',
            chamber: scenario.voteChamber,
            source: 'openstates',
            sourceId: `v:${slug}`,
            sessionId,
            votedOn,
            question: 'SB 1 - 3rd Reading',
            result: 'pass',
          })
          .returning({ id: votes.id });
        await database.db.insert(votePositions).values({
          voteId: found(vote?.id, `the inserted vote v:${slug}`),
          legislatorId,
          voterKey: slug,
          voterName: slug,
          option: 'yes',
          rawOption: 'yes',
        });
        expected.set(slug, {
          category: modelCategory(scenario, votedOn),
          hasLiveTerms: scenario.terms.some((term) => term.removed !== true),
          label: `${scenario.name} @ ${votedOn}`,
        });
      }
    }
    report = await collectQaReport({ db: database.db, clock: { now: () => NOW } });
  }, 120_000);

  it('the scenarios exercise all three categories', () => {
    const categories = new Set([...expected.values()].map((entry) => entry.category));
    expect(categories).toEqual(new Set(['strict', 'allowance', 'mismatch']));
  });

  it('every position is in exactly the set the model predicts, and the sets are disjoint', () => {
    const seatingSlugs = new Set(report.openFirstTermSeatings.map((entry) => entry.legislatorSlug));
    const mismatchBySlug = new Map(
      report.voterChamberMismatches.map((entry) => [entry.legislatorSlug, entry] as const),
    );
    const observed = [...expected.entries()].map(([slug, entry]) => {
      const inSeating = seatingSlugs.has(slug);
      const inMismatch = mismatchBySlug.has(slug);
      const category: Category | 'both' =
        inSeating && inMismatch
          ? 'both'
          : inSeating
            ? 'allowance'
            : inMismatch
              ? 'mismatch'
              : 'strict';
      return { label: entry.label, category };
    });
    expect(observed).toEqual(
      [...expected.values()].map((entry) => ({ label: entry.label, category: entry.category })),
    );
  });

  it('a legislator with no live terms is a no-terms mismatch, never a seating (NULL propagation)', () => {
    for (const [slug, entry] of expected) {
      if (entry.hasLiveTerms) {
        continue;
      }
      expect(report.openFirstTermSeatings.some((row) => row.legislatorSlug === slug)).toBe(false);
      expect(
        report.voterChamberMismatches.find((row) => row.legislatorSlug === slug),
      ).toMatchObject({
        kind: 'no-terms',
        positions: 1,
      });
    }
  });

  it('the seating totals equal the model count and every seating row is derived', () => {
    const modelAllowance = [...expected.values()].filter(
      (entry) => entry.category === 'allowance',
    ).length;
    expect(report.openFirstTermSeatingTotals.positions).toBe(modelAllowance);
    expect(report.openFirstTermSeatingTotals.legislators).toBe(modelAllowance);
    expect(report.openFirstTermSeatings.every((row) => row.termStartSource === 'derived')).toBe(
      true,
    );
  });
});
