/**
 * Test support (never imported by production code): the seat-test truth table of M2-21 design §8.1.
 * The TypeScript helpers (`open-first-term-allowance.test.ts`) and the SQL fragments evaluated in
 * Postgres (`open-first-term-allowance-sql.integration.test.ts`) must both reproduce every row.
 */
import type { TermDateSource } from '@just-us/db';

/** One case: a term, the legislator's earliest live start, a vote date, and the three expected answers. */
export interface SeatTestCase {
  readonly name: string;
  readonly startOn: string;
  readonly endOn: string | null;
  readonly startSource: TermDateSource;
  readonly earliestStartOn: string | null;
  readonly votedOn: string;
  readonly expected: {
    readonly strict: boolean;
    readonly openBackwards: boolean;
    readonly withAllowance: boolean;
  };
}

export const SEAT_TEST_TRUTH_TABLE: readonly SeatTestCase[] = [
  {
    name: '1 derived earliest open term, vote before its start: seated through the allowance',
    startOn: '2026-11-04',
    endOn: null,
    startSource: 'derived',
    earliestStartOn: '2026-11-04',
    votedOn: '2025-11-18',
    expected: { strict: false, openBackwards: true, withAllowance: true },
  },
  {
    name: '2 published earliest open term, vote before its start: not seated',
    startOn: '2026-11-04',
    endOn: null,
    startSource: 'published',
    earliestStartOn: '2026-11-04',
    votedOn: '2025-11-18',
    expected: { strict: false, openBackwards: false, withAllowance: false },
  },
  {
    name: '3 published earliest open term, vote after its start: seated strictly',
    startOn: '2022-11-09',
    endOn: null,
    startSource: 'published',
    earliestStartOn: '2022-11-09',
    votedOn: '2026-01-14',
    expected: { strict: true, openBackwards: false, withAllowance: true },
  },
  {
    name: '4 derived later term keeps its start',
    startOn: '2026-11-04',
    endOn: null,
    startSource: 'derived',
    earliestStartOn: '2022-11-09',
    votedOn: '2025-11-18',
    expected: { strict: false, openBackwards: false, withAllowance: false },
  },
  {
    name: '5 derived earliest closed term, vote after its end: the end bounds',
    startOn: '2025-11-18',
    endOn: '2026-11-03',
    startSource: 'derived',
    earliestStartOn: '2025-11-18',
    votedOn: '2026-11-04',
    expected: { strict: false, openBackwards: true, withAllowance: false },
  },
  {
    name: '6 derived earliest closed term, vote on its last day: inclusive end',
    startOn: '2025-11-18',
    endOn: '2026-11-03',
    startSource: 'derived',
    earliestStartOn: '2025-11-18',
    votedOn: '2026-11-03',
    expected: { strict: true, openBackwards: true, withAllowance: true },
  },
  {
    name: '7 published earliest closed term, vote on its first day: inclusive start',
    startOn: '2026-11-04',
    endOn: '2027-01-01',
    startSource: 'published',
    earliestStartOn: '2026-11-04',
    votedOn: '2026-11-04',
    expected: { strict: true, openBackwards: false, withAllowance: true },
  },
  {
    name: '8 no earliest start (SQL null semantics): nothing is open backwards',
    startOn: '2026-11-04',
    endOn: null,
    startSource: 'derived',
    earliestStartOn: null,
    votedOn: '2025-11-18',
    expected: { strict: false, openBackwards: false, withAllowance: false },
  },
  {
    name: '9 Lana Late: published start 2026-02-01, vote 2026-01-14',
    startOn: '2026-02-01',
    endOn: null,
    startSource: 'published',
    earliestStartOn: '2026-02-01',
    votedOn: '2026-01-14',
    expected: { strict: false, openBackwards: false, withAllowance: false },
  },
  {
    name: '10 published earliest, vote the day before its start: not seated',
    startOn: '2026-02-01',
    endOn: null,
    startSource: 'published',
    earliestStartOn: '2026-02-01',
    votedOn: '2026-01-31',
    expected: { strict: false, openBackwards: false, withAllowance: false },
  },
  {
    name: '11 derived earliest, vote the day before its start: allowance only',
    startOn: '2026-02-01',
    endOn: null,
    startSource: 'derived',
    earliestStartOn: '2026-02-01',
    votedOn: '2026-01-31',
    expected: { strict: false, openBackwards: true, withAllowance: true },
  },
  {
    name: '12 derived earliest, vote on its start day: strict',
    startOn: '2026-02-01',
    endOn: null,
    startSource: 'derived',
    earliestStartOn: '2026-02-01',
    votedOn: '2026-02-01',
    expected: { strict: true, openBackwards: true, withAllowance: true },
  },
  {
    name: '13 derived earliest closed, vote the day after its end: end bounds the allowance',
    startOn: '2026-02-01',
    endOn: '2026-06-30',
    startSource: 'derived',
    earliestStartOn: '2026-02-01',
    votedOn: '2026-07-01',
    expected: { strict: false, openBackwards: true, withAllowance: false },
  },
  {
    name: '14 derived start equal to an earlier published earliest elsewhere: later term keeps its start',
    startOn: '2026-02-01',
    endOn: null,
    startSource: 'derived',
    earliestStartOn: '2025-01-01',
    votedOn: '2026-01-31',
    expected: { strict: false, openBackwards: false, withAllowance: false },
  },
  {
    name: '15 published term sharing the earliest day (same-day derived twin is judged separately): not open backwards',
    startOn: '2026-02-01',
    endOn: '2026-06-30',
    startSource: 'published',
    earliestStartOn: '2026-02-01',
    votedOn: '2025-12-01',
    expected: { strict: false, openBackwards: false, withAllowance: false },
  },
  {
    name: '16 derived earliest, vote years before: allowance has no lower limit',
    startOn: '2026-02-01',
    endOn: null,
    startSource: 'derived',
    earliestStartOn: '2026-02-01',
    votedOn: '1999-12-31',
    expected: { strict: false, openBackwards: true, withAllowance: true },
  },
];
