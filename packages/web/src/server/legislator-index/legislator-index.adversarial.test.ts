/**
 * Tester's adversarial cases for the legislators index model (M2-15): ordering, grouping and
 * neutrality, derived from the design's public interface.
 */
import { describe, expect, it } from 'vitest';
import {
  loadAllLegislatorFixtures,
  loadLegislatorFixture,
} from '../../testing/legislator-page-fixtures.js';
import type { LegislatorPageView } from '../read-models/legislator-page-view.js';
import { toLegislatorIndexModel } from './legislator-index-model.js';
import { compareLegislatorsByName } from './legislator-name-order.js';

const base = loadLegislatorFixture('andre-carson');
const AS_OF = '2026-12-20';

function named(slug: string, displayName: string, familyName: string | null): LegislatorPageView {
  return { ...base, slug, displayName, familyName };
}

function orderOf(views: readonly LegislatorPageView[]): readonly string[] {
  return [...views].sort(compareLegislatorsByName).map((view) => view.slug);
}

describe('name order', () => {
  it('sorts particles, compound surnames and accents as a reader expects', () => {
    const views = [
      named('van-natter', 'Jane VanNatter', 'VanNatter'),
      named('garcia-wilburn', 'Pat Garcia Wilburn', 'Garcia Wilburn'),
      named('delaney', 'Tim DeLaney', 'DeLaney'),
      named('deery', 'Phil Deery', 'Deery'),
      named('devon', 'Al DeVon', 'DeVon'),
      named('dant-chesser', 'Sam Dant Chesser', 'Dant Chesser'),
      named('obrien', "Pam O'Brien", "O'Brien"),
      named('andre', 'Andre Carson', 'Carson'),
      named('andre-accent', 'André Carson', 'Carson'),
    ];
    const order = orderOf(views);
    expect(order.indexOf('deery')).toBeLessThan(order.indexOf('delaney'));
    expect(order.indexOf('delaney')).toBeLessThan(order.indexOf('devon'));
    expect(order.indexOf('dant-chesser')).toBeLessThan(order.indexOf('deery'));
    expect(order.indexOf('garcia-wilburn')).toBeGreaterThan(order.indexOf('devon'));
    expect(order.indexOf('van-natter')).toBe(order.length - 1);
    expect(order.indexOf('obrien')).toBeGreaterThan(order.indexOf('garcia-wilburn'));
  });

  it('is total and stable: accent variants and identical names order the same in any input order', () => {
    const views = [
      named('b-slug', 'Andre Carson', 'Carson'),
      named('a-slug', 'Andre Carson', 'Carson'),
      named('c-slug', 'André Carson', 'Carson'),
    ];
    const forward = orderOf(views);
    const backward = orderOf([...views].reverse());
    expect(forward).toEqual(backward);
    expect(new Set(forward).size).toBe(3);
  });

  it('falls back to the display name when the family name is null', () => {
    const order = orderOf([named('z', 'Zed Zebra', null), named('a', 'Amy Adams', null)]);
    expect(order).toEqual(['a', 'z']);
  });

  it('keeps suffixes out of the family-name key (Yakym III sorts under Y)', () => {
    const order = orderOf([
      named('yakym', 'Rudy Yakym III', 'Yakym'),
      named('young', 'Todd Young', 'Young'),
      named('walker', 'Greg Walker', 'Walker'),
    ]);
    expect(order).toEqual(['walker', 'yakym', 'young']);
  });
});

describe('index model', () => {
  const fixtures = loadAllLegislatorFixtures();

  it('is independent of input order', () => {
    expect(toLegislatorIndexModel([...fixtures].reverse(), AS_OF)).toEqual(
      toLegislatorIndexModel(fixtures, AS_OF),
    );
  });

  it('lists every view exactly once across groups, links being the legislator path', () => {
    const model = toLegislatorIndexModel(fixtures, AS_OF);
    const rows = model.groups.flatMap((group) => group.rows);
    expect(rows.map((row) => row.slug).sort()).toEqual(fixtures.map((view) => view.slug).sort());
    for (const row of rows) {
      expect(row.href).toBe(`/legislators/${row.slug}`);
    }
  });

  it('puts the former and the no-seat members last, in Former members', () => {
    const model = toLegislatorIndexModel(fixtures, AS_OF);
    const ids = model.groups.map((group) => group.id);
    expect(ids.at(-1)).toBe('former-members');
    const former = model.groups.find((group) => group.id === 'former-members');
    expect(former?.rows.map((row) => row.slug)).toEqual(
      expect.arrayContaining(['greg-walker', 'andy-zay']),
    );
  });

  it('places an incoming member in the chamber group the day before and the day of taking office', () => {
    const [term] = base.terms;
    if (term === undefined) throw new Error('fixture has no term');
    const incoming: LegislatorPageView = {
      ...base,
      terms: [{ ...term, startOn: '2027-01-03', endOn: null }],
    };
    for (const date of ['2026-12-20', '2027-01-02', '2027-01-03']) {
      const model = toLegislatorIndexModel([incoming], date);
      expect(
        model.groups.map((group) => group.id),
        date,
      ).toEqual(['us-house']);
    }
    const before = toLegislatorIndexModel([incoming], '2026-12-20').groups[0]?.rows[0]?.detail;
    expect(before?.date?.isoDate).toBe('2027-01-03');
    expect(before?.text).toContain('takes office');
    const during = toLegislatorIndexModel([incoming], '2027-01-03').groups[0]?.rows[0]?.detail;
    expect(during?.date).toBeNull();
  });

  it('puts a term that ended yesterday in Former members with its end date, and today still serving', () => {
    const [term] = base.terms;
    if (term === undefined) throw new Error('fixture has no term');
    const ending: LegislatorPageView = { ...base, terms: [{ ...term, endOn: '2026-12-19' }] };
    const gone = toLegislatorIndexModel([ending], '2026-12-20').groups[0];
    expect(gone?.id).toBe('former-members');
    expect(gone?.rows[0]?.detail.date?.isoDate).toBe('2026-12-19');
    const stillHere = toLegislatorIndexModel([ending], '2026-12-19').groups[0];
    expect(stillHere?.id).toBe('us-house');
  });

  it('handles the empty list and a malformed date', () => {
    const empty = toLegislatorIndexModel([], AS_OF);
    expect(empty.groups).toEqual([]);
    expect(empty.emptySentence).not.toBeNull();
    expect(() => toLegislatorIndexModel(fixtures, '2026-13-45')).toThrow();
    expect(() => toLegislatorIndexModel(fixtures, 'not a date')).toThrow();
  });

  it('copy is neutral: no evaluative words, no address talk', () => {
    const model = toLegislatorIndexModel(fixtures, AS_OF);
    const text = [
      model.pageTitle,
      model.description,
      model.intro,
      model.lookupPrompt.beforeLink,
      model.lookupPrompt.linkText,
      model.emptySentence ?? '',
      ...model.groups.flatMap((group) => [
        group.heading,
        group.intro,
        ...group.rows.map((row) => row.detail.text),
      ]),
    ].join(' ');
    expect(text).not.toMatch(
      /\b(best|worst|good|bad|failed|controversial|corrupt|extreme|radical|conservative|liberal|progressive|top|leading|powerful|should|must)\b/i,
    );
  });
});
