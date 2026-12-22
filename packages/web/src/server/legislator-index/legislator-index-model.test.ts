import { describe, expect, it } from 'vitest';
import {
  loadAllLegislatorFixtures,
  loadLegislatorFixture,
} from '../../testing/legislator-page-fixtures.js';
import { WebRouteKeyInvalidError } from '../errors.js';
import { selectSeatStatus, toLegislatorPageModel } from '../legislator-page-model.js';
import type {
  LegislatorPageView,
  LegislatorTermView,
} from '../read-models/legislator-page-view.js';
import { FORMER_MEMBERS_INTRO, LEGISLATOR_INDEX_EMPTY_SENTENCE } from './legislator-index-copy.js';
import {
  type LegislatorIndexGroupId,
  type LegislatorIndexModel,
  type LegislatorIndexRow,
  legislatorIndexGroupOf,
  toLegislatorIndexModel,
} from './legislator-index-model.js';

/** The build date the fixtures were recorded around (one day after the recording, 2026-12-20). */
const AS_OF = '2026-12-20';

const fixtures = loadAllLegislatorFixtures();
const model = toLegislatorIndexModel(fixtures, AS_OF);

function groupOfSlug(indexModel: LegislatorIndexModel, slug: string): LegislatorIndexGroupId {
  const group = indexModel.groups.find((candidate) =>
    candidate.rows.some((row) => row.slug === slug),
  );
  if (group === undefined) {
    throw new Error(`${slug} is in no group`);
  }
  return group.id;
}

function rowOf(indexModel: LegislatorIndexModel, slug: string): LegislatorIndexRow {
  const row = indexModel.groups.flatMap((group) => group.rows).find((entry) => entry.slug === slug);
  if (row === undefined) {
    throw new Error(`no row for ${slug}`);
  }
  return row;
}

function withTerms(
  view: LegislatorPageView,
  terms: readonly LegislatorTermView[],
): LegislatorPageView {
  return { ...view, terms };
}

function onlyTerm(view: LegislatorPageView): LegislatorTermView {
  const [term] = view.terms;
  if (term === undefined) {
    throw new Error(`${view.slug} has no term`);
  }
  return term;
}

describe('toLegislatorIndexModel over the recorded fixtures', () => {
  it('lists every legislator exactly once', () => {
    const slugs = model.groups.flatMap((group) => group.rows.map((row) => row.slug));
    expect(slugs.toSorted()).toEqual(fixtures.map((view) => view.slug).toSorted());
  });

  it.each([
    ['todd-young', 'us-senate', 'Republican, statewide'],
    ['andre-carson', 'us-house', 'Democratic, District 7'],
    ['allissa-impink', 'indiana-senate', 'Democratic, District 46'],
    ['mark-genda', 'indiana-house', 'Republican, District 41'],
    ['michelle-davis', 'indiana-senate', 'Republican, District 41'],
    ['andy-zay', 'former-members', 'Republican, seat not in our records'],
  ] as const)('%s is in %s with "%s"', (slug, groupId, detail) => {
    expect(groupOfSlug(model, slug)).toBe(groupId);
    expect(rowOf(model, slug).detail).toEqual({
      beforeDate: detail,
      date: null,
      afterDate: '',
      text: detail,
    });
  });

  it('greg-walker is a former member, with the seat spelled out and the end date for <time>', () => {
    expect(groupOfSlug(model, 'greg-walker')).toBe('former-members');
    expect(rowOf(model, 'greg-walker').detail).toEqual({
      beforeDate: 'Republican, Indiana State Senator for Senate District 41 until ',
      date: { label: 'November 3, 2026', isoDate: '2026-11-03' },
      afterDate: '',
      text: 'Republican, Indiana State Senator for Senate District 41 until November 3, 2026',
    });
  });

  it('links each name to its legislator page', () => {
    expect(rowOf(model, 'todd-young')).toMatchObject({
      displayName: 'Todd Young',
      href: '/legislators/todd-young',
    });
  });

  it('orders groups U.S. Senate, U.S. House, Indiana Senate, Indiana House, Former members', () => {
    expect(model.groups.map((group) => [group.id, group.heading])).toEqual([
      ['us-senate', 'U.S. Senate'],
      ['us-house', 'U.S. House'],
      ['indiana-senate', 'Indiana Senate'],
      ['indiana-house', 'Indiana House'],
      ['former-members', 'Former members'],
    ]);
  });

  it('counts members under each chamber heading and explains the former group', () => {
    expect(model.groups.map((group) => group.intro)).toEqual([
      '1 member.',
      '1 member.',
      '2 members.',
      '1 member.',
      FORMER_MEMBERS_INTRO,
    ]);
  });

  it('orders rows by family name within a group', () => {
    const indianaSenate = model.groups.find((group) => group.id === 'indiana-senate');
    expect(indianaSenate?.rows.map((row) => row.slug)).toEqual([
      'michelle-davis',
      'allissa-impink',
    ]);
    const former = model.groups.find((group) => group.id === 'former-members');
    expect(former?.rows.map((row) => row.slug)).toEqual(['greg-walker', 'andy-zay']);
  });

  it('carries the page copy and no empty sentence', () => {
    expect(model).toMatchObject({
      pageTitle: 'Indiana legislators',
      lookupPrompt: { href: '/lookup', linkText: 'look up your address' },
      navLabel: 'Chambers on this page',
      emptySentence: null,
    });
  });

  it('is deterministic: same model for any input order and across calls', () => {
    expect(toLegislatorIndexModel(fixtures.toReversed(), AS_OF)).toEqual(model);
    expect(toLegislatorIndexModel([...fixtures.slice(3), ...fixtures.slice(0, 3)], AS_OF)).toEqual(
      model,
    );
    expect(toLegislatorIndexModel(fixtures, AS_OF)).toEqual(model);
  });
});

describe('toLegislatorIndexModel: seat status edges', () => {
  const young = loadLegislatorFixture('todd-young');
  const genda = loadLegislatorFixture('mark-genda');

  it('an incoming member is in the chamber of the seat they take, with "takes office" and the date', () => {
    const incoming = withTerms(genda, [{ ...onlyTerm(genda), startOn: '2027-01-03' }]);
    const indexModel = toLegislatorIndexModel([incoming], AS_OF);
    expect(groupOfSlug(indexModel, 'mark-genda')).toBe('indiana-house');
    expect(rowOf(indexModel, 'mark-genda').detail).toEqual({
      beforeDate: 'Republican, District 41, takes office ',
      date: { label: 'January 3, 2027', isoDate: '2027-01-03' },
      afterDate: '',
      text: 'Republican, District 41, takes office January 3, 2027',
    });
  });

  it('the same member a day after the term ends moves to former members', () => {
    const ended = withTerms(young, [{ ...onlyTerm(young), endOn: '2026-12-19' }]);
    const indexModel = toLegislatorIndexModel([ended], AS_OF);
    expect(indexModel.groups.map((group) => group.id)).toEqual(['former-members']);
    expect(rowOf(indexModel, 'todd-young').detail.text).toBe(
      'Republican, U.S. Senator for Indiana until December 19, 2026',
    );
    // On the end date itself (inclusive) they are still serving.
    expect(groupOfSlug(toLegislatorIndexModel([ended], '2026-12-19'), 'todd-young')).toBe(
      'us-senate',
    );
  });

  it('a null party reads "Party not in our records"; the term party wins over the legislator party', () => {
    const noParty = withTerms({ ...genda, party: null }, [{ ...onlyTerm(genda), party: null }]);
    expect(rowOf(toLegislatorIndexModel([noParty], AS_OF), 'mark-genda').detail.text).toBe(
      'Party not in our records, District 41',
    );
    const termParty = withTerms({ ...genda, party: null }, [
      { ...onlyTerm(genda), party: 'Independent' },
    ]);
    expect(rowOf(toLegislatorIndexModel([termParty], AS_OF), 'mark-genda').detail.text).toBe(
      'Independent, District 41',
    );
    const zay = { ...loadLegislatorFixture('andy-zay'), party: null };
    expect(rowOf(toLegislatorIndexModel([zay], AS_OF), 'andy-zay').detail.text).toBe(
      'Party not in our records, seat not in our records',
    );
  });

  it('a null district number falls back to the district name', () => {
    const term = onlyTerm(genda);
    const unnumbered = withTerms(genda, [
      { ...term, district: { ...term.district, number: null, name: 'Indiana House at-large' } },
    ]);
    expect(rowOf(toLegislatorIndexModel([unnumbered], AS_OF), 'mark-genda').detail.text).toBe(
      'Republican, Indiana House at-large',
    );
  });

  it('a null family name sorts by display name', () => {
    const anonymousFamily = {
      ...genda,
      familyName: null,
      displayName: 'Aaron Zzz',
      slug: 'aaron-zzz',
    };
    const indianaHouse = toLegislatorIndexModel([genda, anonymousFamily], AS_OF).groups[0];
    expect(indianaHouse?.rows.map((row) => row.slug)).toEqual(['aaron-zzz', 'mark-genda']);
  });

  it('omits empty groups', () => {
    expect(toLegislatorIndexModel([young], AS_OF).groups.map((group) => group.id)).toEqual([
      'us-senate',
    ]);
  });

  it('with no legislators at all, gives no groups and the empty sentence', () => {
    expect(toLegislatorIndexModel([], AS_OF)).toMatchObject({
      groups: [],
      emptySentence: LEGISLATOR_INDEX_EMPTY_SENTENCE,
    });
  });

  it('rejects a build date that is not a calendar date', () => {
    expect(() => toLegislatorIndexModel(fixtures, '2026-13-01')).toThrow(RangeError);
  });

  it('rejects a slug that cannot form a path, as the legislator route would', () => {
    expect(() => toLegislatorIndexModel([{ ...young, slug: 'Todd Young' }], AS_OF)).toThrow(
      WebRouteKeyInvalidError,
    );
  });
});

describe('legislatorIndexGroupOf', () => {
  const young = loadLegislatorFixture('todd-young');
  const term = onlyTerm(young);

  it('maps a seat to its chamber group, and former or seatless members to former-members', () => {
    expect(
      legislatorIndexGroupOf('federal', { kind: 'serving', term, heldSince: term.startOn }),
    ).toBe('us-senate');
    expect(
      legislatorIndexGroupOf('federal', { kind: 'incoming', term: { ...term, chamber: 'house' } }),
    ).toBe('us-house');
    expect(
      legislatorIndexGroupOf('state', { kind: 'serving', term, heldSince: term.startOn }),
    ).toBe('indiana-senate');
    expect(
      legislatorIndexGroupOf('state', { kind: 'incoming', term: { ...term, chamber: 'house' } }),
    ).toBe('indiana-house');
    expect(legislatorIndexGroupOf('state', { kind: 'former', term })).toBe('former-members');
    expect(legislatorIndexGroupOf('federal', { kind: 'no-seat-on-record' })).toBe('former-members');
  });

  it('agrees with M2-06 selectSeatStatus for the chamber-mover', () => {
    const davis = loadLegislatorFixture('michelle-davis');
    expect(legislatorIndexGroupOf(davis.level, selectSeatStatus(davis.terms, AS_OF))).toBe(
      'indiana-senate',
    );
  });
});

describe('a re-elected member on the index and the page share heldSince (M2-23)', () => {
  const carson = loadLegislatorFixture('andre-carson');
  const [servingTerm] = carson.terms;
  if (servingTerm === undefined) {
    throw new Error('fixture andre-carson has no terms');
  }
  const term119 = { ...servingTerm, startOn: '2025-01-03', endOn: '2027-01-02' };
  const term120 = { ...servingTerm, startOn: '2027-01-03', endOn: null };
  const reelected: LegislatorPageView = { ...carson, terms: [term120, term119] };
  const AFTER_120TH_OPENS = '2027-01-04';

  it('the seat status the index groups by carries the date the page prints', () => {
    const seat = selectSeatStatus(reelected.terms, AFTER_120TH_OPENS);
    expect(seat).toEqual({ kind: 'serving', term: term120, heldSince: '2025-01-03' });
    const pageRow = toLegislatorPageModel(reelected, AFTER_120TH_OPENS).details.find(
      (row) => row.term === 'In this seat since',
    );
    expect(seat.kind === 'serving' ? seat.heldSince : null).toBe(pageRow?.isoDate);
  });

  it('the index row is unchanged: grouped by seat, no "since" date printed', () => {
    const indexModel = toLegislatorIndexModel([reelected], AFTER_120TH_OPENS);
    expect(groupOfSlug(indexModel, 'andre-carson')).toBe('us-house');
    expect(rowOf(indexModel, 'andre-carson').detail).toEqual({
      beforeDate: 'Democratic, District 7',
      date: null,
      afterDate: '',
      text: 'Democratic, District 7',
    });
  });
});
