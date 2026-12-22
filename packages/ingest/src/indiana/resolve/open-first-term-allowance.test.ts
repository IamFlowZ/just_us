import { describe, expect, it } from 'vitest';
import { SEAT_TEST_TRUTH_TABLE } from '../test-support/seat-test-truth-table.js';
import {
  earliestStartOn,
  isOpenBackwardsTerm,
  OPEN_BACKWARDS_START_SOURCE,
  termSeatsOn,
  termSeatsOnWithOpenFirstTerm,
} from './open-first-term-allowance.js';

describe('seat tests against the shared truth table (M2-21)', () => {
  it.each(SEAT_TEST_TRUTH_TABLE)('$name', (seatCase) => {
    const term = {
      startOn: seatCase.startOn,
      endOn: seatCase.endOn,
      startSource: seatCase.startSource,
    };
    expect({
      strict: termSeatsOn(term, seatCase.votedOn),
      openBackwards: isOpenBackwardsTerm(term, seatCase.earliestStartOn),
      withAllowance: termSeatsOnWithOpenFirstTerm(term, seatCase.earliestStartOn, seatCase.votedOn),
    }).toEqual(seatCase.expected);
  });

  it('covers both a published and a derived earliest term', () => {
    const sources = new Set(
      SEAT_TEST_TRUTH_TABLE.filter((seatCase) => seatCase.startOn === seatCase.earliestStartOn).map(
        (seatCase) => seatCase.startSource,
      ),
    );
    expect([...sources].sort()).toEqual(['derived', 'published']);
  });

  it('only a derived start is open backwards', () => {
    expect(OPEN_BACKWARDS_START_SOURCE).toBe('derived');
  });
});

describe('earliestStartOn', () => {
  it('is null for no terms', () => {
    expect(earliestStartOn([])).toBeNull();
  });

  it('is the minimum start, whatever the order', () => {
    expect(
      earliestStartOn([
        { startOn: '2026-11-04' },
        { startOn: '2022-11-09' },
        { startOn: '2025-11-18' },
      ]),
    ).toBe('2022-11-09');
  });
});
