import { hasErrorCode } from '@just-us/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadBillPageFixture,
  REPRESENTATIVE_BILL_PAGES,
} from '../../testing/representative-bill-pages.js';
import { DISPLAY_TIME_ZONE } from '../calendar-dates.js';
import { WEB_ERROR_CODES } from '../errors.js';
import { escapedLength } from '../escape-html-text.js';
import type { BillActionView, BillPageView } from '../read-models/bill-page-view.js';
import { BILL_BUILT_PATH_PATTERN } from '../route-patterns.js';
import { billPath, legislatorPath, votePath } from '../site-routes.js';
import {
  type BillPageModel,
  collapseDuplicateActions,
  isReaderUrl,
  META_DESCRIPTION_MAX_CHARACTERS,
  orderActionsNewestFirst,
  orderVersions,
  selectReaderLinks,
  toBillPageModel,
  toMetaDescription,
} from './bill-page-model.js';
import type { PublishedLinkBuilders } from './published-link-builders.js';

const NO_LINKS: PublishedLinkBuilders = { legislatorHref: () => null, voteHref: () => null };
const ALL_LINKS: PublishedLinkBuilders = { legislatorHref: legislatorPath, voteHref: votePath };

const HR_1 = loadBillPageFixture('hr-1-119');
const HB_1001 = loadBillPageFixture('hb-1001-2026');

function model(view: BillPageView, links: PublishedLinkBuilders = NO_LINKS): BillPageModel {
  return toBillPageModel(view, links);
}

function action(overrides: Partial<BillActionView>): BillActionView {
  return {
    sequence: 1,
    actedOn: '2025-01-01',
    actedAt: null,
    chamber: null,
    description: 'Introduced.',
    classification: [],
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('every recorded fixture', () => {
  it.each(REPRESENTATIVE_BILL_PAGES)(
    '%s builds a model whose path matches the built-path pattern',
    (_slug, view) => {
      const page = model(view);
      expect(page.path).toBe(billPath(view.routeKey));
      expect(`${page.path.slice(1)}/index.html`).toMatch(BILL_BUILT_PATH_PATTERN);
      // html-validate long-title: '<documentTitle> | just us' stays under 70 characters.
      expect(escapedLength(`${page.documentTitle} | just us`)).toBeLessThan(70);
      expect(page.metaDescription.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARACTERS);
    },
  );
});

describe('identity', () => {
  it('H.R. 1: identifier as heading, title, context line, congress.gov link, latest action', () => {
    vi.stubEnv('TZ', DISPLAY_TIME_ZONE);
    const page = model(HR_1);
    expect(page).toMatchObject({
      path: '/bills/us/119/hr/1',
      documentTitle: 'H.R. 1, 119th Congress',
      heading: 'H.R. 1',
      title: HR_1.title,
      officialTitle: null,
      contextLine: 'A House bill in the 119th Congress, introduced May 20, 2025.',
      officialPage: {
        url: 'https://www.congress.gov/bill/119th-congress/house-bill/1',
        label: 'Official page on congress.gov',
      },
      // The §0.7 trap: a legislative date must not shift to July 3 in Indiana time.
      latestAction: {
        date: { iso: '2025-07-04', text: 'July 4, 2025' },
        description: 'Became Public Law No: 119-21.',
      },
    });
  });

  it('HB 1001: Indiana session phrase and iga.in.gov link', () => {
    const page = model(HB_1001);
    expect(page.documentTitle).toBe('HB 1001, Indiana 2026 Regular Session');
    expect(page.contextLine).toMatch(
      /^A House bill in the Indiana General Assembly’s 2026 Regular Session, introduced \w+ \d+, 2026\.$/,
    );
    expect(page.officialPage?.label).toBe('Official page on iga.in.gov');
  });

  it('an Indiana hr is a House resolution, not a federal House bill', () => {
    expect(model(loadBillPageFixture('hr-15-2026')).contextLine).toMatch(
      /^A House resolution in the Indiana/,
    );
  });

  it('keeps the official title only when it differs from the title', () => {
    expect(model({ ...HR_1, officialTitle: HR_1.title }).officialTitle).toBeNull();
    expect(model({ ...HR_1, officialTitle: 'One Big Beautiful Bill Act' }).officialTitle).toBe(
      'One Big Beautiful Bill Act',
    );
  });

  it('omits the introduction date and the official page when absent', () => {
    const page = model({
      ...HR_1,
      introducedOn: null,
      officialPageUrl: null,
      latestAction: null,
      actions: [],
    });
    expect(page.contextLine).toBe('A House bill in the 119th Congress.');
    expect(page.officialPage).toBeNull();
    expect(page.latestAction).toBeNull();
  });

  it('throws WEB_UNKNOWN_BILL_TYPE on a type outside the vocabulary', () => {
    const view = { ...HR_1, routeKey: { ...HR_1.routeKey, billType: 'hb' } };
    let thrown: unknown;
    try {
      model(view);
    } catch (error) {
      thrown = error;
    }
    expect(hasErrorCode(thrown, WEB_ERROR_CODES.WEB_UNKNOWN_BILL_TYPE)).toBe(true);
  });
});

describe('toMetaDescription', () => {
  it('keeps a short title whole', () => {
    expect(toMetaDescription('Vehicle Bill.')).toBe('Vehicle Bill.');
  });

  it('cuts a long title at a word boundary with an ellipsis', () => {
    const title = `${'word '.repeat(60)}end`;
    const description = toMetaDescription(title);
    expect(description.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARACTERS);
    expect(description).toMatch(/word…$/);
  });

  it('cuts a single unbroken run too', () => {
    expect(toMetaDescription('x'.repeat(400)).length).toBe(META_DESCRIPTION_MAX_CHARACTERS);
  });
});

describe('orderVersions', () => {
  it("H.R. 1's six versions oldest first with the public law last", () => {
    expect(orderVersions('federal', HR_1.versions).map((version) => version.sourceKey)).toEqual([
      'rh',
      'eh',
      'pcs',
      'eas',
      'enr',
      'PLAW-119publ21',
    ]);
  });

  it("moves S. 2398's type:public-law version last", () => {
    const view = loadBillPageFixture('s-2398-119');
    expect(orderVersions('federal', view.versions).map((version) => version.sourceKey)).toEqual([
      'is',
      'rs',
      'es',
      'enr',
      'type:public-law',
    ]);
  });

  it('HB 1001 by sequence ascending, the last flagged latest', () => {
    const ordered = orderVersions('state', HB_1001.versions);
    expect(ordered.map((version) => version.sequence)).toEqual(
      HB_1001.versions.map((version) => version.sequence).toSorted((a, b) => a - b),
    );
    const items = model(HB_1001).versions;
    expect(items.map((item) => item.isLatest)).toEqual([false, false, false, false, false, true]);
  });
});

describe('orderActionsNewestFirst', () => {
  it("SB 179's out-of-order Indiana rows come out newest first", () => {
    const view = loadBillPageFixture('sb-179-2026');
    const ordered = orderActionsNewestFirst('state', view.actions);
    const dates = ordered.map((entry) => entry.actedOn);
    expect(dates).toEqual(dates.toSorted().toReversed());
    // Same day: the later sequence (Signed by the Governor) is the later event.
    expect(ordered.slice(0, 2).map((entry) => entry.description)).toEqual([
      'Signed by the Governor',
      'Public Law 147',
    ]);
  });

  it('federal: sequence ascending within a day is already newest first', () => {
    const ordered = orderActionsNewestFirst('federal', [
      action({ sequence: 2, actedOn: '2025-01-01', description: 'b' }),
      action({ sequence: 1, actedOn: '2025-01-01', description: 'a' }),
      action({ sequence: 3, actedOn: '2024-12-31', description: 'c' }),
    ]);
    expect(ordered.map((entry) => entry.description)).toEqual(['a', 'b', 'c']);
  });
});

describe('collapseDuplicateActions', () => {
  it('H.R. 1: the Became Public Law pair is one row (chamber null), Presented to President one row (House)', () => {
    const rows = model(HR_1).actions;
    expect(rows.filter((row) => row.description === 'Became Public Law No: 119-21.')).toEqual([
      {
        date: { iso: '2025-07-04', text: 'July 4, 2025' },
        chamberName: null,
        description: 'Became Public Law No: 119-21.',
      },
    ]);
    expect(rows.filter((row) => row.description === 'Presented to President.')).toEqual([
      {
        date: { iso: '2025-07-03', text: 'July 3, 2025' },
        chamberName: 'House',
        description: 'Presented to President.',
      },
    ]);
    expect(rows.length).toBeLessThan(HR_1.actions.length);
  });

  it('takes the first non-null chamber of a group and keeps the first position', () => {
    const collapsed = collapseDuplicateActions([
      action({ sequence: 1, description: 'Same.' }),
      action({ sequence: 2, description: 'Other.' }),
      action({ sequence: 3, description: 'Same.', chamber: 'senate' }),
    ]);
    expect(collapsed.map((entry) => [entry.sequence, entry.chamber])).toEqual([
      [1, 'senate'],
      [2, null],
    ]);
  });

  it('keeps same text on different days', () => {
    expect(
      collapseDuplicateActions([
        action({ actedOn: '2025-01-01' }),
        action({ actedOn: '2025-01-02' }),
      ]),
    ).toHaveLength(2);
  });

  it('is not applied to Indiana pages', () => {
    const duplicate = action({
      actedOn: '2026-01-06',
      description: 'First reading',
      chamber: 'house',
    });
    const page = model({ ...HB_1001, actions: [duplicate, { ...duplicate, sequence: 2 }] });
    expect(page.actions).toHaveLength(2);
  });
});

describe('selectReaderLinks', () => {
  it('html before pdf, xml variants skipped', () => {
    expect(
      selectReaderLinks([
        { mediaType: 'application/pdf', url: 'https://example.gov/a.pdf' },
        { mediaType: 'application/xml', url: 'https://example.gov/a.xml' },
        { mediaType: 'text/html', url: 'https://example.gov/a.htm' },
        { mediaType: 'text/html', url: 'https://example.gov/b.htm' },
      ]),
    ).toEqual([
      { mediaType: 'text/html', url: 'https://example.gov/a.htm' },
      { mediaType: 'application/pdf', url: 'https://example.gov/a.pdf' },
    ]);
  });

  it('no links → none (text_url is not part of the view, so it can never be used)', () => {
    expect(selectReaderLinks([])).toEqual([]);
    const view = loadBillPageFixture('s-2398-119');
    expect(view.versions[0]).not.toHaveProperty('textUrl');
    const lawVersion = model(view).versions.at(-1);
    expect(lawVersion).toMatchObject({ name: 'Public Law', links: [] });
  });

  it('labels each link with the version name and the format', () => {
    const enrolled = model(HR_1).versions.find((version) => version.name === 'Enrolled Bill');
    expect(enrolled?.links.map((link) => link.label)).toEqual([
      'Read “Enrolled Bill” (web page)',
      'Read “Enrolled Bill” (PDF)',
    ]);
    expect(enrolled?.links[0]?.url).toMatch(/^https:\/\/www\.congress\.gov\//);
  });

  it('H.R. 10401 has no versions yet', () => {
    expect(model(loadBillPageFixture('hr-10401-119')).versions).toEqual([]);
  });
});

describe('sponsors', () => {
  it('federal House sponsor with party, state and district; cosponsor count', () => {
    const page = model(HR_1);
    expect(page.sponsors).toEqual({
      kind: 'federal',
      sponsor: {
        name: 'Rep. Jodey C. Arrington',
        detail: '(Republican, Texas, District 19)',
        note: null,
        href: null,
      },
      cosponsorCount: 0,
      cosponsorCountText: '0 cosponsors.',
      indianaCosponsors: [],
    });
  });

  it('a senator has no district', () => {
    const page = model(loadBillPageFixture('s-68-119'));
    if (page.sponsors.kind !== 'federal') {
      throw new Error('expected a federal sponsor');
    }
    expect(page.sponsors.sponsor.name).toMatch(/^Sen\. /);
    expect(page.sponsors.sponsor.detail).not.toContain('District');
  });

  it('links the federal sponsor when we track them and legislator pages are built', () => {
    const view = loadBillPageFixture('hr-9535-119');
    const federalSponsor = view.federalSponsor;
    if (federalSponsor === null) {
      throw new Error('expected a sponsor');
    }
    const linked = model(
      { ...view, federalSponsor: { ...federalSponsor, legislatorSlug: 'andre-carson' } },
      ALL_LINKS,
    );
    expect(linked.sponsors).toMatchObject({ sponsor: { href: '/legislators/andre-carson' } });
  });

  it('H.R. 9535: Indiana cosponsors by family name, with joined and withdrew notes', () => {
    const page = model(loadBillPageFixture('hr-9535-119'), ALL_LINKS);
    if (page.sponsors.kind !== 'federal') {
      throw new Error('expected federal');
    }
    expect(page.sponsors.indianaCosponsors.map((person) => [person.name, person.note])).toEqual([
      ['James R. Baird', 'joined June 30, 2026'],
      ['Mark B. Messmer', 'joined June 30, 2026, withdrew on July 22, 2026'],
      ['Marlin A. Stutzman', 'joined July 27, 2026'],
    ]);
    expect(page.sponsors.indianaCosponsors[0]?.href).toMatch(/^\/legislators\//);
  });

  it('a federal bill whose detail is not loaded shows the pending state, not zero cosponsors', () => {
    const page = model({
      ...HR_1,
      detailPending: true,
      federalSponsor: null,
      federalCosponsorCount: null,
      sponsorships: [],
    });
    expect(page.sponsors).toEqual({ kind: 'federalPending' });
  });

  it('a fetched federal bill without its sponsor is read-model drift and throws', () => {
    let thrown: unknown;
    try {
      model({ ...HR_1, federalSponsor: null });
    } catch (error) {
      thrown = error;
    }
    expect(hasErrorCode(thrown, WEB_ERROR_CODES.WEB_STORED_DATA_INVALID)).toBe(true);
  });

  it('HB 1001: Indiana groups in role order, sorted by family name, plain text without legislator pages', () => {
    const page = model(HB_1001);
    if (page.sponsors.kind !== 'state') {
      throw new Error('expected state');
    }
    expect(
      page.sponsors.groups.map((group) => [
        group.heading,
        group.people.map((person) => person.name),
      ]),
    ).toEqual([
      ['Authors', ['Doug Miller']],
      ['Coauthors', ['Tony Isa', "Tim O'Brien"]],
      ['Sponsors in the second chamber', ['Blake Doriot', 'Chris Garten']],
      ['Cosponsors in the second chamber', ['David Niezgodski']],
    ]);
    expect(page.sponsors.groups[0]?.people[0]).toEqual({
      name: 'Doug Miller',
      detail: '(Republican)',
      note: null,
      href: null,
    });
  });

  it('only roles present get a group; a vehicle bill may have none', () => {
    const page = model({
      ...HB_1001,
      sponsorships: HB_1001.sponsorships.filter((s) => s.role === 'author'),
    });
    expect(page.sponsors).toMatchObject({ kind: 'state', groups: [{ role: 'author' }] });
    expect(model({ ...HB_1001, sponsorships: [] }).sponsors).toEqual({ kind: 'state', groups: [] });
  });

  it('an unresolved sponsor shows the printed name without a link', () => {
    const [first] = HB_1001.sponsorships;
    if (first === undefined) {
      throw new Error('expected a sponsorship');
    }
    const page = model({ ...HB_1001, sponsorships: [{ ...first, legislator: null }] }, ALL_LINKS);
    expect(page.sponsors).toMatchObject({
      groups: [{ people: [{ name: first.sponsorName, detail: null, href: null }] }],
    });
  });
});

describe('roll calls', () => {
  it('H.R. 1: newest first as M2-05 orders them, amendment number in the question, source result text', () => {
    const rows = model(HR_1).rollCalls;
    expect(rows).toHaveLength(HR_1.rollCalls.length);
    expect(rows[0]).toMatchObject({
      chamberName: 'House',
      question: 'On Motion to Concur in the Senate Amendment',
      resultText: 'Passed',
      tallyText: '218 yes, 214 no',
      href: null,
    });
    expect(rows[2]).toMatchObject({
      chamberName: 'Senate',
      question: 'On the Amendment (S.Amdt. 2360)',
      description: 'In the nature of a substitute.',
      resultText: 'Amendment Agreed to',
    });
  });

  it('Indiana: Passed/Failed from passed, and did-not-vote only when non-zero', () => {
    const rows = model(HB_1001).rollCalls;
    expect(rows[0]).toMatchObject({
      resultText: 'Passed',
      tallyText: '72 yes, 21 no, 7 did not vote',
    });
    const [first] = HB_1001.rollCalls;
    if (first === undefined) {
      throw new Error('expected a roll call');
    }
    const failed = model({ ...HB_1001, rollCalls: [{ ...first, passed: false, presentCount: 2 }] });
    expect(failed.rollCalls[0]).toMatchObject({
      resultText: 'Failed',
      tallyText: '72 yes, 21 no, 2 present, 7 did not vote',
    });
  });

  it('links each roll call to its vote route once vote pages are built', () => {
    const rows = model(HR_1, ALL_LINKS).rollCalls;
    const [first] = HR_1.rollCalls;
    expect(first).toBeDefined();
    expect(rows[0]?.href).toBe(first === undefined ? undefined : votePath(first.voteRouteKey));
  });
});

describe('stored links and roles the page refuses', () => {
  it.each([
    ['https://www.congress.gov/a.htm', true],
    ['http://iga.in.gov/a.pdf', true],
    ['javascript:alert(1)', false],
    ['data:text/html,x', false],
    ['/relative/path', false],
    ['not a url', false],
  ] as const)('isReaderUrl(%j) is %s', (url, expected) => {
    expect(isReaderUrl(url)).toBe(expected);
  });

  it('never selects a non-http link, and never links a non-http official page', () => {
    expect(selectReaderLinks([{ mediaType: 'text/html', url: 'javascript:alert(1)' }])).toEqual([]);
    expect(model({ ...HR_1, officialPageUrl: 'javascript:alert(1)' }).officialPage).toBeNull();
  });

  it.each([
    ['an Indiana bill', HB_1001, 'frobnicator'],
    ['a federal bill', loadBillPageFixture('hr-9535-119'), 'author'],
  ] as const)('a role %s does not store throws WEB_STORED_DATA_INVALID', (_case, view, role) => {
    const [first] = view.sponsorships;
    if (first === undefined) {
      throw new Error('expected a sponsorship');
    }
    const rogue = { ...first, role: role as typeof first.role };
    let thrown: unknown;
    try {
      model({ ...view, sponsorships: [rogue] });
    } catch (error) {
      thrown = error;
    }
    expect(hasErrorCode(thrown, WEB_ERROR_CODES.WEB_STORED_DATA_INVALID)).toBe(true);
  });
});

describe('where it stands', () => {
  it.each(['hb-1001-2026', 'sb-179-2026', 'hr-1-119', 's-2398-119'] as const)(
    '%s: the status is the first row of the history',
    (slug) => {
      const page = model(loadBillPageFixture(slug));
      const [first] = page.actions;
      expect(first).toBeDefined();
      expect(page.latestAction).toEqual({ date: first?.date, description: first?.description });
    },
  );

  it('HB 1001 reads as law, not as awaiting signature (the stored latest action lags)', () => {
    const view = loadBillPageFixture('hb-1001-2026');
    const page = model(view);
    expect(page.latestAction?.description).not.toBe(view.latestAction?.description);
    expect(page.latestAction?.date.iso).toBe(
      view.actions
        .map((action) => action.actedOn)
        .toSorted()
        .at(-1),
    );
  });

  it('falls back to the stored latest action only when no action is stored', () => {
    const page = model({ ...HB_1001, actions: [] });
    expect(page.latestAction).toEqual({
      date: { iso: HB_1001.latestAction?.actedOn, text: expect.any(String) },
      description: HB_1001.latestAction?.description,
    });
  });
});
