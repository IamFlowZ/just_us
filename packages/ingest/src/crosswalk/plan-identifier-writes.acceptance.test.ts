/**
 * Independent acceptance tests for `planIdentifierWrites`, derived from the M1-05 design (§3.11)
 * and the card's attack list, not from the implementer's own tests:
 *   - insert / update / unchanged classification
 *   - conflicts: a (scheme, value) already held by another legislator, and two desired rows
 *     claiming the same (scheme, value) — the "a LIS id reassigned to a different bioguide" and
 *     "an identifier whose legislator does not exist [in our tracked set]" attack-list scenarios
 *   - never plans a delete, even when `desired` omits a scheme `existing` has
 */
import { describe, expect, it } from 'vitest';
import type { DesiredIdentifier } from './map-legislator-identifiers.js';
import { type ExistingIdentifier, planIdentifierWrites } from './plan-identifier-writes.js';

const YOUNG = 'legislator-young';
const BANKS = 'legislator-banks';

function desired(
  legislatorId: string,
  scheme: DesiredIdentifier['scheme'],
  value: string,
): DesiredIdentifier {
  return { legislatorId, scheme, value };
}

function existing(legislatorId: string, scheme: string, value: string): ExistingIdentifier {
  return { legislatorId, scheme, value };
}

describe('planIdentifierWrites: acceptance (design §3.11)', () => {
  it('classifies a brand-new (legislator, scheme) as an insert', () => {
    const plan = planIdentifierWrites([desired(YOUNG, 'lis', 'S391')], []);
    expect(plan).toEqual({
      writes: [desired(YOUNG, 'lis', 'S391')],
      newRows: 1,
      unchanged: 0,
      conflicts: [],
    });
  });

  it('leaves an identical stored value unchanged (no write)', () => {
    const plan = planIdentifierWrites(
      [desired(YOUNG, 'bioguide', 'Y000064')],
      [existing(YOUNG, 'bioguide', 'Y000064')],
    );
    expect(plan.writes).toEqual([]);
    expect(plan.unchanged).toBe(1);
    expect(plan.newRows).toBe(0);
  });

  it('plans an update when the stored value for (legislator, scheme) differs', () => {
    const plan = planIdentifierWrites(
      [desired(YOUNG, 'govtrack', '412428')],
      [existing(YOUNG, 'govtrack', '000000')],
    );
    expect(plan.writes).toEqual([desired(YOUNG, 'govtrack', '412428')]);
    expect(plan.newRows).toBe(0); // an update, not an insert
    expect(plan.unchanged).toBe(0);
  });

  it('attack: a LIS id reassigned to a different bioguide is a conflict, not a write', () => {
    // Banks's identifier row still carries S391 (say, from a stale prior crosswalk run), but the
    // fresh mapping now wants S391 for Young. The desired row must not be written, and Banks's
    // stale row must not be touched either (planIdentifierWrites never plans a delete or an
    // overwrite of another legislator's row).
    const plan = planIdentifierWrites(
      [desired(YOUNG, 'lis', 'S391')],
      [existing(BANKS, 'lis', 'S391')],
    );
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([
      { desired: desired(YOUNG, 'lis', 'S391'), heldByLegislatorId: BANKS },
    ]);
    expect(plan.newRows).toBe(0);
    expect(plan.unchanged).toBe(0);
  });

  it('attack: two desired rows claiming the same (scheme, value) both become conflicts', () => {
    // A mapping bug (or a source listing one LIS id under two bioguides) must never let either
    // legislator's row through: the unique (scheme, value) constraint would fire on whichever
    // writes second, rolling back the whole crosswalk transaction.
    const plan = planIdentifierWrites(
      [desired(YOUNG, 'lis', 'S391'), desired(BANKS, 'lis', 'S391')],
      [],
    );
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toHaveLength(2);
    expect(plan.conflicts.map((conflict) => conflict.desired.legislatorId).toSorted()).toEqual(
      [BANKS, YOUNG].toSorted(),
    );
  });

  it('attack: an identifier already held by the SAME legislator under a different scheme is not a conflict', () => {
    // Sanity check that the conflict key is (scheme, value), not value alone.
    const plan = planIdentifierWrites(
      [desired(YOUNG, 'wikidata', 'Q25483')],
      [existing(YOUNG, 'lis', 'Q25483')],
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.writes).toEqual([desired(YOUNG, 'wikidata', 'Q25483')]);
  });

  it('never plans a delete: a scheme missing from `desired` but present in `existing` is left alone', () => {
    // `openstates` and `iga` identifiers (owned by other sources) must survive a crosswalk run
    // that says nothing about them.
    const plan = planIdentifierWrites(
      [desired(YOUNG, 'bioguide', 'Y000064')],
      [existing(YOUNG, 'bioguide', 'Y000064'), existing(YOUNG, 'openstates', 'ocd-person/abc')],
    );
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([]);
    // Nothing in the plan even mentions the openstates row: there is no "removal" concept here.
    expect(JSON.stringify(plan)).not.toContain('openstates');
  });

  it('a real multi-scheme run: Young inserts, Banks partially updates, one Banks scheme is a conflict', () => {
    const plan = planIdentifierWrites(
      [
        desired(YOUNG, 'bioguide', 'Y000064'),
        desired(YOUNG, 'lis', 'S391'),
        desired(BANKS, 'bioguide', 'B001299'),
        desired(BANKS, 'lis', 'S429'),
        desired(BANKS, 'govtrack', '412702'),
      ],
      [
        existing(YOUNG, 'bioguide', 'Y000064'), // unchanged
        existing(BANKS, 'bioguide', 'B001299'), // unchanged
        existing(BANKS, 'govtrack', '000000'), // stale -> update
        existing('someone-else', 'lis', 'S429'), // conflict: held by another legislator
      ],
    );
    expect(plan.unchanged).toBe(2);
    expect(plan.writes.map((row) => row.scheme).toSorted()).toEqual(['govtrack', 'lis']);
    expect(plan.newRows).toBe(1); // Young's lis is a fresh insert
    expect(plan.conflicts).toEqual([
      { desired: desired(BANKS, 'lis', 'S429'), heldByLegislatorId: 'someone-else' },
    ]);
  });
});
