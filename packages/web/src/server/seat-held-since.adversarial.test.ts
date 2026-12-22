import { describe, expect, it } from 'vitest';
import {
  LEGISLATOR_FIXTURE_SLUGS,
  loadLegislatorFixture,
} from '../testing/legislator-page-fixtures.js';
import { SEAT_DATE_NOTE } from './legislator-copy.js';
import { toLegislatorIndexModel } from './legislator-index/legislator-index-model.js';
import { selectSeatStatus, toLegislatorPageModel } from './legislator-page-model.js';
import type { LegislatorPageView, LegislatorTermView } from './read-models/legislator-page-view.js';
import { heldSeatSince } from './seat-held-since.js';

type Chamber = LegislatorTermView['chamber'];
const CD4 = { code: 'IN-CD-04', name: "Indiana's 4th congressional district", number: 4 };

function t(
  startOn: string,
  endOn: string | null,
  chamber: Chamber = 'house',
  district = CD4,
): LegislatorTermView {
  return { chamber, party: 'Republican', startOn, endOn, district };
}

/** The CD-04 scenario member's terms (read-model-scenario.ts). */
const CD4_SCENARIO_TERMS = [
  t('2019-01-03', '2021-01-02'),
  t('2023-01-03', '2025-01-02'),
  t('2025-01-03', '2027-01-02'),
  t('2027-01-03', null),
];

function viewWith(
  terms: readonly LegislatorTermView[],
  base: LegislatorPageView = loadLegislatorFixture('andre-carson'),
): LegislatorPageView {
  return { ...base, terms };
}

describe('heldSeatSince adversarial (M2-23)', () => {
  it('stops at a one-day gap in the middle of a three-term chain, in every input order', () => {
    const a = t('2019-01-03', '2021-01-02');
    // 2021-01-03 .. 2021-01-03 missing is a one-day gap: b starts 2021-01-04.
    const b = t('2021-01-04', '2023-01-02');
    const c = t('2023-01-03', '2025-01-02');
    const serving = t('2025-01-03', null);
    const orders = [
      [a, b, c, serving],
      [serving, c, b, a],
      [c, a, serving, b],
      [b, serving, a, c],
    ];
    for (const order of orders) {
      expect(heldSeatSince(order, serving)).toBe('2021-01-04');
    }
  });

  it('a one-day gap directly before the serving term is not bridged', () => {
    expect(heldSeatSince([t('2020-01-01', '2024-12-31')], t('2025-01-02', null))).toBe(
      '2025-01-02',
    );
  });

  it('an earlier term ending after the serving start joins; one ending the same day joins', () => {
    const serving = t('2025-01-03', null);
    expect(heldSeatSince([t('2023-01-03', '2026-06-01')], serving)).toBe('2023-01-03');
    expect(heldSeatSince([t('2023-01-03', '2025-01-03')], serving)).toBe('2023-01-03');
    expect(heldSeatSince([t('2023-01-03', '2025-01-02')], serving)).toBe('2023-01-03');
    expect(heldSeatSince([t('2023-01-03', '2025-01-01')], serving)).toBe('2025-01-03');
  });

  it('an open earlier term in the same seat joins', () => {
    expect(heldSeatSince([t('2015-01-03', null)], t('2025-01-03', null))).toBe('2015-01-03');
  });

  it('duplicate identical terms, including the serving term itself, change nothing', () => {
    const serving = t('2025-01-03', null);
    expect(heldSeatSince([serving, { ...serving }, { ...serving }], serving)).toBe('2025-01-03');
    const prior = t('2023-01-03', '2025-01-02');
    expect(heldSeatSince([prior, { ...prior }, serving], serving)).toBe('2023-01-03');
  });

  it('the same district code in the other chamber never joins, even touching', () => {
    const serving = t('2025-01-03', null, 'senate');
    expect(heldSeatSince([t('2023-01-03', '2025-01-02', 'house')], serving)).toBe('2025-01-03');
  });

  it('crosses a leap day and a year boundary', () => {
    expect(heldSeatSince([t('2020-01-01', '2028-02-29')], t('2028-03-01', null))).toBe(
      '2020-01-01',
    );
    expect(heldSeatSince([t('2020-01-01', '2028-02-28')], t('2028-03-01', null))).toBe(
      '2028-03-01',
    );
    expect(heldSeatSince([t('2020-01-01', '2026-12-31')], t('2027-01-01', null))).toBe(
      '2020-01-01',
    );
    expect(heldSeatSince([t('2020-01-01', '2026-12-30')], t('2027-01-01', null))).toBe(
      '2027-01-01',
    );
    // A non-leap year: 2027-02-28 then 2027-03-01 touch.
    expect(heldSeatSince([t('2020-01-01', '2027-02-28')], t('2027-03-01', null))).toBe(
      '2020-01-01',
    );
  });

  it('a future same-seat term does not pull the date forward', () => {
    const serving = t('2025-01-03', null);
    expect(heldSeatSince([serving, t('2030-01-03', null)], serving)).toBe('2025-01-03');
    expect(heldSeatSince([serving, t('2027-01-03', '2028-01-02')], serving)).toBe('2025-01-03');
  });

  it('a serving term that starts before an earlier-listed term does not throw and never moves later', () => {
    const serving = t('2020-01-03', null);
    const later = t('2025-01-03', '2026-01-02');
    expect(() => heldSeatSince([later, serving], serving)).not.toThrow();
    expect(heldSeatSince([later, serving], serving)).toBe('2020-01-03');
    // An end before its own start (bad data) is tolerated.
    const inverted = t('2024-01-03', '2019-01-02');
    expect(() => heldSeatSince([inverted, serving], serving)).not.toThrow();
    expect(heldSeatSince([inverted, serving], serving)).toBe('2020-01-03');
  });

  it('is pure: the same answer twice, and the frozen input array and its terms are untouched', () => {
    const terms = Object.freeze(
      CD4_SCENARIO_TERMS.map((term) =>
        Object.freeze({ ...term, district: Object.freeze({ ...term.district }) }),
      ),
    );
    const serving = terms[3] as LegislatorTermView;
    const before = JSON.stringify(terms);
    const first = heldSeatSince(terms, serving);
    const second = heldSeatSince(terms, serving);
    expect(first).toBe('2023-01-03');
    expect(second).toBe(first);
    expect(JSON.stringify(terms)).toBe(before);
  });
});

describe('seat-since on the page and the index (M2-23)', () => {
  const AS_OF = '2026-12-19';

  it('the page row equals selectSeatStatus.heldSince for every serving fixture; other kinds print no chain', () => {
    for (const slug of LEGISLATOR_FIXTURE_SLUGS) {
      const view = loadLegislatorFixture(slug);
      const seat = selectSeatStatus(view.terms, AS_OF);
      const model = toLegislatorPageModel(view, AS_OF);
      const sinceRows = model.details.filter((row) => row.term === 'In this seat since');
      if (seat.kind === 'serving') {
        expect(sinceRows, slug).toEqual([expect.objectContaining({ isoDate: seat.heldSince })]);
        expect(model.seatDateNote, slug).toBe(SEAT_DATE_NOTE);
      } else {
        expect(sinceRows, slug).toHaveLength(0);
        expect(model.seatDateNote, slug).toBeNull();
      }
    }
  });

  it('a former member prints only its end date; an incoming member its start, unchanged', () => {
    const former = toLegislatorPageModel(
      viewWith([t('2019-01-03', '2021-01-02'), t('2021-01-03', '2026-12-18')]),
      AS_OF,
    );
    expect(former.seat.kind).toBe('former');
    expect(former.details.filter((row) => row.term.includes('seat'))).toEqual([
      expect.objectContaining({ term: 'In this seat until', isoDate: '2026-12-18' }),
    ]);
    expect(former.seatDateNote).toBeNull();

    const incoming = toLegislatorPageModel(viewWith([t('2027-01-03', null)]), AS_OF);
    expect(incoming.seat.kind).toBe('incoming');
    expect(incoming.details.filter((row) => row.term.includes('seat'))).toEqual([
      expect.objectContaining({ term: 'Takes this seat on', isoDate: '2027-01-03' }),
    ]);
    expect(incoming.seatDateNote).toBeNull();
  });

  it('an incoming member with an earlier non-contiguous term takes the seat on its own start', () => {
    const model = toLegislatorPageModel(
      viewWith([t('2019-01-03', '2021-01-02'), t('2027-01-03', null)]),
      AS_OF,
    );
    expect(model.details.find((row) => row.term === 'Takes this seat on')?.isoDate).toBe(
      '2027-01-03',
    );
  });

  it('the CD-04 scenario terms print 2023-01-03 on build dates before and after 2027-01-03', () => {
    for (const asOf of ['2026-12-22', '2027-01-02', '2027-01-03', '2027-01-04', '2027-06-01']) {
      const model = toLegislatorPageModel(viewWith(CD4_SCENARIO_TERMS), asOf);
      expect(model.seat.kind, asOf).toBe('serving');
      expect(model.details.find((row) => row.term === 'In this seat since')?.isoDate, asOf).toBe(
        '2023-01-03',
      );
    }
  });

  it('michelle-davis shows 2026-11-04 on 2027-01-04 and 2027-06-01', () => {
    const view = loadLegislatorFixture('michelle-davis');
    for (const asOf of ['2027-01-04', '2027-06-01']) {
      const model = toLegislatorPageModel(view, asOf);
      expect(model.details.find((row) => row.term === 'In this seat since')?.isoDate, asOf).toBe(
        '2026-11-04',
      );
    }
  });

  it('the index groups a re-elected member exactly as the page does, and prints no since date', () => {
    const view = viewWith(CD4_SCENARIO_TERMS);
    const index = toLegislatorIndexModel([view], '2027-06-01');
    expect(index.groups.map((group) => group.id)).toEqual(['us-house']);
    expect(JSON.stringify(index)).not.toContain('2023');
  });
});
