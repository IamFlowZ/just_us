import { describe, expect, it } from 'vitest';
import type { LegislatorTermView } from './read-models/legislator-page-view.js';
import { heldSeatSince, seatKeyOf } from './seat-held-since.js';

type District = LegislatorTermView['district'];

const IN_CD_04: District = {
  code: 'IN-CD-04',
  name: "Indiana's 4th congressional district",
  number: 4,
};
const IN_US_SEN: District = { code: 'IN-US-SEN', name: 'Indiana', number: null };
const IN_SD_35: District = { code: 'IN-SD-35', name: 'Indiana Senate District 35', number: 35 };
const IN_SD_41: District = { code: 'IN-SD-41', name: 'Indiana Senate District 41', number: 41 };
const IN_HD_58: District = { code: 'IN-HD-58', name: 'Indiana House District 58', number: 58 };
const IN_HD_20: District = { code: 'IN-HD-20', name: 'Indiana House District 20', number: 20 };
const IN_HD_21: District = { code: 'IN-HD-21', name: 'Indiana House District 21', number: 21 };

function termIn(
  chamber: LegislatorTermView['chamber'],
  district: District,
  startOn: string,
  endOn: string | null,
): LegislatorTermView {
  return { chamber, party: 'Republican', startOn, endOn, district };
}

const house = (startOn: string, endOn: string | null): LegislatorTermView =>
  termIn('house', IN_CD_04, startOn, endOn);

describe('seatKeyOf', () => {
  it('differs by chamber and by district code, and ignores dates and party', () => {
    expect(seatKeyOf(house('2025-01-03', null))).toBe(seatKeyOf(house('2019-01-03', '2021-01-02')));
    expect(seatKeyOf(termIn('senate', IN_CD_04, '2025-01-03', null))).not.toBe(
      seatKeyOf(house('2025-01-03', null)),
    );
    expect(seatKeyOf(termIn('house', IN_HD_20, '2025-01-03', null))).not.toBe(
      seatKeyOf(termIn('house', IN_HD_21, '2025-01-03', null)),
    );
  });
});

describe('heldSeatSince: contiguous same-seat terms', () => {
  it('a re-elected House member (119th then 120th) shows the 119th start', () => {
    const previous = house('2025-01-03', '2027-01-02');
    const serving = house('2027-01-03', null);
    expect(heldSeatSince([serving, previous], serving)).toBe('2025-01-03');
  });

  it('a re-elected senator shows the earlier term start', () => {
    const previous = termIn('senate', IN_US_SEN, '2025-01-03', '2027-01-02');
    const serving = termIn('senate', IN_US_SEN, '2027-01-03', null);
    expect(heldSeatSince([serving, previous], serving)).toBe('2025-01-03');
  });

  it('follows a three-link chain to its first start', () => {
    const first = termIn('house', IN_HD_20, '2016-11-09', '2018-11-06');
    const second = termIn('house', IN_HD_20, '2018-11-07', '2020-11-03');
    const serving = termIn('house', IN_HD_20, '2020-11-04', null);
    expect(heldSeatSince([serving, second, first], serving)).toBe('2016-11-09');
  });

  it('does not depend on input order', () => {
    const first = house('2023-01-03', '2025-01-02');
    const second = house('2025-01-03', '2027-01-02');
    const serving = house('2027-01-03', null);
    const orders: readonly (readonly LegislatorTermView[])[] = [
      [serving, second, first],
      [first, second, serving],
      [second, serving, first],
      [first, serving, second],
    ];
    for (const terms of orders) {
      expect(heldSeatSince(terms, serving)).toBe('2023-01-03');
    }
  });

  it('an Indiana same-seat role split joins (SD-35, split 2022-07-27)', () => {
    const earlier = termIn('senate', IN_SD_35, '2018-11-07', '2022-07-27');
    const serving = termIn('senate', IN_SD_35, '2022-07-28', null);
    expect(heldSeatSince([serving, earlier], serving)).toBe('2018-11-07');
  });

  it('joins across a month and a leap-day boundary', () => {
    const earlier = house('2023-01-03', '2024-02-29');
    const serving = house('2024-03-01', null);
    expect(heldSeatSince([serving, earlier], serving)).toBe('2023-01-03');
  });
});

describe('heldSeatSince: seat changes', () => {
  it('a House-to-Senate mover with touching dates shows the new seat start', () => {
    const oldSeat = house('2025-01-03', '2027-01-02');
    const serving = termIn('senate', IN_US_SEN, '2027-01-03', null);
    expect(heldSeatSince([serving, oldSeat], serving)).toBe('2027-01-03');
  });

  it('an Indiana House-to-Senate mover (michelle-davis shape) shows the Senate start', () => {
    const oldSeat = termIn('house', IN_HD_58, '2025-11-18', '2026-11-03');
    const serving = termIn('senate', IN_SD_41, '2026-11-04', null);
    expect(heldSeatSince([serving, oldSeat], serving)).toBe('2026-11-04');
  });

  it('same chamber, different district, touching dates: the new start', () => {
    const oldSeat = termIn('house', IN_HD_20, '2018-11-07', '2022-11-08');
    const serving = termIn('house', IN_HD_21, '2022-11-09', null);
    expect(heldSeatSince([serving, oldSeat], serving)).toBe('2022-11-09');
  });
});

describe('heldSeatSince: gaps are never bridged', () => {
  it('a one-day gap is not joined', () => {
    const earlier = house('2019-01-03', '2021-01-01');
    const serving = house('2021-01-03', null);
    expect(heldSeatSince([serving, earlier], serving)).toBe('2021-01-03');
  });

  it('a two-year gap (lost a term, returned) is not joined', () => {
    const earlier = house('2019-01-03', '2021-01-02');
    const serving = house('2023-01-03', null);
    expect(heldSeatSince([serving, earlier], serving)).toBe('2023-01-03');
  });

  it('a gap behind a contiguous link stops the chain at the link', () => {
    const beforeGap = house('2019-01-03', '2021-01-02');
    const link = house('2023-01-03', '2025-01-02');
    const serving = house('2025-01-03', null);
    expect(heldSeatSince([beforeGap, serving, link], serving)).toBe('2023-01-03');
  });
});

describe('heldSeatSince: anomalies join silently; non-runs are ignored', () => {
  it('an overlapping pair joins at the earliest start', () => {
    const earlier = termIn('senate', IN_SD_35, '2018-11-07', '2022-08-15');
    const serving = termIn('senate', IN_SD_35, '2022-07-28', null);
    expect(heldSeatSince([serving, earlier], serving)).toBe('2018-11-07');
  });

  it('a same-day pair (end equals next start) joins at the earliest start', () => {
    const earlier = termIn('senate', IN_SD_35, '2018-11-07', '2022-07-28');
    const serving = termIn('senate', IN_SD_35, '2022-07-28', null);
    expect(heldSeatSince([serving, earlier], serving)).toBe('2018-11-07');
  });

  it('an open earlier term in the same seat joins (an open end reaches every date)', () => {
    const openEarlier = house('2020-01-03', null);
    const serving = house('2025-01-03', null);
    expect(heldSeatSince([openEarlier, serving], serving)).toBe('2020-01-03');
  });

  it('two terms with the same start give that start', () => {
    const twin = house('2025-01-03', '2027-01-02');
    const serving = house('2025-01-03', null);
    expect(heldSeatSince([twin, serving], serving)).toBe('2025-01-03');
  });

  it('ignores a future same-seat term', () => {
    const serving = house('2025-01-03', '2027-01-02');
    const future = house('2027-01-03', null);
    expect(heldSeatSince([future, serving], serving)).toBe('2025-01-03');
  });

  it('returns the serving start when nothing joins, even with no other terms or an absent serving term', () => {
    const serving = house('2025-01-03', null);
    expect(heldSeatSince([serving], serving)).toBe('2025-01-03');
    expect(heldSeatSince([], serving)).toBe('2025-01-03');
  });
});
