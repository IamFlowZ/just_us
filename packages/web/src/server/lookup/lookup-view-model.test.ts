import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALLEN_COUNTY_LEGISLATORS,
  resolvedOutcome,
  STATEHOUSE_LEGISLATORS,
  STATEHOUSE_MATCHED_ADDRESS_TEXT,
  withOverlap,
  withVacancy,
} from '../../testing/lookup-test-data.js';
import type { LookupPageOutcome } from './lookup-outcome.js';
import {
  headingOf,
  type LookupPageView,
  type ResolvedView,
  toLookupPageView,
} from './lookup-view-model.js';

/** Link state under test: M2-05's isPageTypeBuilt('legislator'), false until M2-06 merges. */
const links = vi.hoisted(() => ({ legislatorPagesBuilt: false }));

vi.mock('./legislator-links.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./legislator-links.js')>();
  return {
    ...original,
    isPageTypeBuilt: () => links.legislatorPagesBuilt,
  };
});

const AS_OF = { now: Date.parse('2026-12-19T15:00:00.000Z') };

function resolvedView(outcome: LookupPageOutcome): ResolvedView {
  const view = toLookupPageView(outcome, AS_OF);
  if (view.kind !== 'resolved') {
    throw new Error('expected a resolved view');
  }
  return view.resolved;
}

afterEach(() => {
  links.legislatorPagesBuilt = false;
});

describe('toLookupPageView: resolved', () => {
  it('groups Congress then the General Assembly, with seat labels and district names', () => {
    const view = resolvedView(resolvedOutcome());
    expect(view.groups.map((group) => group.heading)).toEqual([
      'In Congress',
      'In the Indiana General Assembly',
    ]);
    expect(
      view.groups.map((group) => group.seats.map((seat) => [seat.office, seat.districtName])),
    ).toEqual([
      [
        ['U.S. Representative', "Indiana's 7th congressional district"],
        ['U.S. Senator', 'Indiana (statewide, U.S. Senate)'],
      ],
      [
        ['State Senator', 'Indiana Senate District 46'],
        ['State Representative', 'Indiana House District 97'],
      ],
    ]);
  });

  it('lists both senators under the one statewide seat', () => {
    const [, senators] = resolvedView(resolvedOutcome()).groups[0].seats;
    expect(senators?.holders.map((holder) => holder.name)).toEqual(
      STATEHOUSE_LEGISLATORS.representations.usSenate.legislators.map(
        (legislator) => legislator.displayName,
      ),
    );
    expect(senators?.holders).toHaveLength(2);
  });

  it('keeps a vacancy as an empty seat, never hiding it', () => {
    const view = resolvedView(
      resolvedOutcome({ legislators: withVacancy(STATEHOUSE_LEGISLATORS, 'stateHouse') }),
    );
    const stateHouse = view.groups[1].seats[1];
    expect(stateHouse?.office).toBe('State Representative');
    expect(stateHouse?.holders).toEqual([]);
  });

  it('shows overlapping terms rather than hiding one', () => {
    const view = resolvedView(
      resolvedOutcome({ legislators: withOverlap(ALLEN_COUNTY_LEGISLATORS, 'congressional') }),
    );
    expect(view.groups[0].seats[0]?.holders).toHaveLength(2);
  });

  it('dates the list in Indiana time: 03:00 UTC on Dec 20 is still Dec 19 in Indianapolis', () => {
    const view = toLookupPageView(resolvedOutcome(), {
      now: Date.parse('2026-12-20T03:00:00.000Z'),
    });
    expect(view.kind === 'resolved' && view.resolved.asOfSentence).toBe(
      'Legislators serving on December 19, 2026.',
    );
  });

  it('names the address list, and adds the fallback note for the 2020 list only', () => {
    const current = resolvedView(resolvedOutcome());
    expect(current.addressListSentence).toBe(
      'The Census Bureau found it in its current address list.',
    );
    expect(current.fallbackNote).toBeNull();
    const fallback = resolvedView(resolvedOutcome({ benchmark: 'census2020' }));
    expect(fallback.addressListSentence).toBe(
      'The Census Bureau found it in its 2020 Census address list.',
    );
    expect(fallback.fallbackNote).toBe(
      "The Census Bureau's current address list did not include this address, so we found it in its 2020 Census address list. Your districts come from the current district maps.",
    );
  });

  it('shows the ZIP notice for zip-changed only', () => {
    expect(resolvedView(resolvedOutcome({ zipCheck: 'zip-changed' })).zipNotice).toBe(
      'The ZIP code in this match is different from the one you entered. Check that this is your address.',
    );
    for (const zipCheck of ['zip-unchanged', 'no-zip-entered', 'no-zip-in-match'] as const) {
      expect(resolvedView(resolvedOutcome({ zipCheck })).zipNotice, zipCheck).toBeNull();
    }
  });

  it('keeps the matched address a Secret in the view', () => {
    const view = resolvedView(resolvedOutcome());
    expect(view.matchedAddress.reveal()).toBe(STATEHOUSE_MATCHED_ADDRESS_TEXT);
    expect(JSON.stringify(view)).not.toContain('WASHINGTON');
  });
});

describe('legislator links follow isPageTypeBuilt (any merge order of M2-05/M2-06)', () => {
  const allHolders = (view: ResolvedView) =>
    view.groups.flatMap((group) => group.seats.flatMap((seat) => seat.holders));

  it('renders names unlinked while the legislator page type is not built', () => {
    links.legislatorPagesBuilt = false;
    expect(allHolders(resolvedView(resolvedOutcome())).map((holder) => holder.href)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('links /legislators/<slug> for both levels once it is built', () => {
    links.legislatorPagesBuilt = true;
    const hrefs = allHolders(resolvedView(resolvedOutcome())).map((holder) => holder.href);
    const slugs = Object.values(STATEHOUSE_LEGISLATORS.representations).flatMap((representation) =>
      representation.legislators.map((legislator) => `/legislators/${legislator.slug}`),
    );
    expect(hrefs).toEqual(slugs);
    expect(
      hrefs.every(
        (href) => href !== null && /^\/legislators\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(href),
      ),
    ).toBe(true);
  });
});

describe('toLookupPageView: misses', () => {
  it('renders the approved no-match guidance with two steps and the closing line', () => {
    const view = toLookupPageView(
      { kind: 'miss', miss: { kind: 'no-match', benchmarksTried: ['current', 'census2020'] } },
      AS_OF,
    );
    expect(view).toMatchObject({
      kind: 'miss',
      title: 'We could not find that address',
      miss: {
        kind: 'no-match',
        paragraphs: [
          'The Census Geocoder found no match for that address in its current or 2020 Census address lists.',
          'Two things usually help:',
        ],
        closing: 'PO boxes do not match; use the street address.',
        fallbackNote: null,
      },
    });
    expect(view.kind === 'miss' && view.miss.steps).toHaveLength(2);
  });

  it('names the count for ambiguous, the seat for placeholder and layer-missing, and the 2020 note', () => {
    const ambiguous = toLookupPageView(
      { kind: 'miss', miss: { kind: 'ambiguous', matchCount: 3, benchmark: 'census2020' } },
      AS_OF,
    );
    expect(ambiguous.kind === 'miss' && ambiguous.miss).toMatchObject({
      paragraphs: [
        'The Census found 3 places that match that address. Add the city and ZIP code so it matches only one.',
      ],
      fallbackNote: 'This match came from the 2020 Census address list.',
    });
    const placeholder = toLookupPageView(
      {
        kind: 'miss',
        miss: {
          kind: 'placeholder-district',
          seat: 'stateSenate',
          censusGeoid: '18ZZZ',
          benchmark: 'current',
        },
      },
      AS_OF,
    );
    expect(placeholder.kind === 'miss' && placeholder.miss.paragraphs[0]).toContain(
      'every state senate district',
    );
    const layer = toLookupPageView(
      {
        kind: 'miss',
        miss: {
          kind: 'layer-missing',
          seat: 'congressional',
          presentLayerKeys: [],
          benchmark: 'current',
        },
      },
      AS_OF,
    );
    expect(layer.kind === 'miss' && layer.miss.paragraphs[0]).toBe(
      'The Census did not return your congressional district, so we cannot find your legislators right now. Please try again later.',
    );
  });
});

describe('toLookupPageView: problems', () => {
  it('gives invalid input a field error and an "Error:" title; the heading drops the prefix', () => {
    const view = toLookupPageView({ kind: 'invalid-address', reason: 'too-long' }, AS_OF);
    expect(view).toEqual({
      kind: 'problem',
      title: 'Error: Check your address',
      problem: {
        kind: 'invalid-address',
        paragraphs: [],
        fieldError: {
          reason: 'too-long',
          message:
            'That address is longer than 100 characters, the most the Census accepts. Try leaving out an apartment or suite number.',
        },
      },
    } satisfies LookupPageView);
    expect(headingOf(view)).toBe('Check your address');
  });

  it('says "about a minute" or "N minutes" on the 429 page', () => {
    const paragraph = (retryAfterSeconds: number) => {
      const view = toLookupPageView({ kind: 'rate-limited', retryAfterSeconds }, AS_OF);
      return view.kind === 'problem' ? view.problem.paragraphs[0] : '';
    };
    expect(paragraph(60)).toContain('please wait about a minute and try again');
    expect(paragraph(1)).toContain('about a minute');
    expect(paragraph(61)).toContain('please wait 2 minutes and try again');
    expect(paragraph(60)).toContain("other people's lookups count too");
  });
});
