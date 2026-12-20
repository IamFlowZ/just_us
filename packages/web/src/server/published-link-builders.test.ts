import { describe, expect, it } from 'vitest';
import { PAGE_TYPES } from './page-types.js';
import { publishedLinkBuilders } from './published-link-builders.js';
import type { BillRouteKey, VoteRouteKey } from './read-models/route-keys.js';

const BILL: BillRouteKey = {
  level: 'federal',
  sessionIdentifier: '119',
  billType: 'hr',
  number: 5103,
};
const VOTE: VoteRouteKey = {
  level: 'state',
  chamber: 'senate',
  sessionIdentifier: '2026',
  congressSession: null,
  rollCallNumber: 231,
  sourceId: 'in:2026:senate:rc:231',
};

describe('publishedLinkBuilders', () => {
  it('links nothing when no detail page type is built', () => {
    const links = publishedLinkBuilders({});
    expect(links.legislatorHref('todd-young')).toBeNull();
    expect(links.billHref(BILL)).toBeNull();
    expect(links.voteHref(VOTE)).toBeNull();
  });

  it('links each family once its page type has a row', () => {
    const links = publishedLinkBuilders({
      legislator: PAGE_TYPES.home,
      bill: PAGE_TYPES.home,
      vote: PAGE_TYPES.home,
    });
    expect(links.legislatorHref('todd-young')).toBe('/legislators/todd-young');
    expect(links.billHref(BILL)).toBe('/bills/us/119/hr/5103');
    expect(links.voteHref(VOTE)).toBe('/votes/in/2026/senate/231');
  });

  it('follows PAGE_TYPES by default: vote pages are built, legislator and bill pages not yet', () => {
    const links = publishedLinkBuilders();
    expect(links.voteHref(VOTE)).toBe(
      Object.hasOwn(PAGE_TYPES, 'vote') ? '/votes/in/2026/senate/231' : null,
    );
    expect(links.legislatorHref('todd-young')).toBe(
      Object.hasOwn(PAGE_TYPES, 'legislator') ? '/legislators/todd-young' : null,
    );
    expect(links.billHref(BILL)).toBe(
      Object.hasOwn(PAGE_TYPES, 'bill') ? '/bills/us/119/hr/5103' : null,
    );
  });

  it('still rejects an invalid key when the family is built', () => {
    const links = publishedLinkBuilders({ legislator: PAGE_TYPES.home });
    expect(() => links.legislatorHref('Not A Slug')).toThrow(/WEB_ROUTE_KEY_INVALID|slug/);
  });
});
