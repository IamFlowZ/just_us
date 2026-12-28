import { describe, expect, it } from 'vitest';
import { DIGEST_CAPTURES } from '../captures.js';
import type { JournalRecord } from '../journal-lines.js';
import {
  LOOKUP_ATTEMPT_GROUPS,
  LOOKUP_OUTCOME_GROUPS,
  type LookupOutcomeWord,
} from '../lookup-outcome-groups.js';
import { FIXTURE_WINDOW, fixtureRecords } from '../testing/digest-fixtures.js';
import { summarizeLookups } from './lookups.js';

const AT = new Date('2026-12-23T12:00:00.000Z');
const lookup = (outcome: string, at: Date = AT): JournalRecord => ({
  at,
  record: { msg: 'address lookup request finished', outcome },
});
const synthetic = (statuses: string, at: Date = AT): JournalRecord => ({
  at,
  record: { msg: 'synthetic lookups finished', statuses },
});
const OUTCOMES = Object.keys(LOOKUP_OUTCOME_GROUPS) as LookupOutcomeWord[];

describe('summarizeLookups', () => {
  it('counts the fixture week without our own three checks', async () => {
    const section = summarizeLookups(
      await fixtureRecords(DIGEST_CAPTURES.lookups),
      await fixtureRecords(DIGEST_CAPTURES.synthetic),
      FIXTURE_WINDOW,
    );
    // Of 4 no-match and 2 rate-limited lines, the markers claim 2 and 1.
    expect(section).toEqual({
      attempted: 8,
      byGroup: { matched: 3, noMatch: 3, failed: 1, turnedAway: 1 },
      outcomes: [
        { outcome: 'resolved', count: 3 },
        { outcome: 'no-match', count: 2 },
        { outcome: 'census-unavailable', count: 1 },
        { outcome: 'invalid-address', count: 1 },
        { outcome: 'rate-limited', count: 1 },
      ],
      notAttempts: 2,
      unrecognised: 0,
      synthetic: 3,
    });
  });

  it.each(OUTCOMES)('puts %s in its one group', (outcome) => {
    const section = summarizeLookups([lookup(outcome)], [], FIXTURE_WINDOW);
    const group = LOOKUP_OUTCOME_GROUPS[outcome];
    expect(section.notAttempts).toBe(group === 'notAnAttempt' ? 1 : 0);
    expect(section.attempted).toBe(group === 'notAnAttempt' ? 0 : 1);
    for (const name of LOOKUP_ATTEMPT_GROUPS) {
      expect(section.byGroup[name]).toBe(name === group ? 1 : 0);
    }
  });

  it('never subtracts below zero, and only for 200 and 429', () => {
    const section = summarizeLookups(
      [lookup('no-match'), lookup('census-unavailable')],
      [synthetic('200 200 503 429')],
      FIXTURE_WINDOW,
    );
    expect(section).toMatchObject({
      attempted: 1,
      byGroup: { noMatch: 0, failed: 1, turnedAway: 0 },
      synthetic: 1,
    });
  });

  it('counts unknown words without naming them, and ignores foreign and inherited ones', () => {
    const section = summarizeLookups(
      [
        lookup('brand-new'),
        lookup('toString'),
        { at: AT, record: { msg: 'other' } },
        { at: AT, record: 7 },
      ],
      [],
      FIXTURE_WINDOW,
    );
    expect(section).toMatchObject({ attempted: 0, unrecognised: 2, outcomes: [] });
  });

  it('leaves out lines outside the week (journalctl --until is inclusive)', () => {
    const end = new Date(FIXTURE_WINDOW.endAt);
    const section = summarizeLookups(
      [lookup('resolved', end)],
      [synthetic('200', end)],
      FIXTURE_WINDOW,
    );
    expect(section).toMatchObject({ attempted: 0, synthetic: 0 });
  });
});
