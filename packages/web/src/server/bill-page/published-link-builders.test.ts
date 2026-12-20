import { describe, expect, it } from 'vitest';
import { PAGE_TYPES, type PageTypeDefinition } from '../page-types.js';
import type { VoteRouteKey } from '../read-models/route-keys.js';
import { legislatorPath, votePath } from '../site-routes.js';
import { publishedLinkBuilders } from './published-link-builders.js';

const VOTE_KEY: VoteRouteKey = {
  level: 'federal',
  chamber: 'senate',
  sessionIdentifier: '119',
  congressSession: 1,
  rollCallNumber: 372,
  sourceId: '119-1-00372',
};
const ROW: PageTypeDefinition = {
  builtPathPattern: /^x$/,
  javaScriptAllowed: false,
  documentBudgetKibibytes: 60,
  fontBudgetKibibytes: 40,
};

describe('publishedLinkBuilders', () => {
  it('links legislators (built since M2-06) and not votes (not built yet) with the shipped table', () => {
    expect(Object.hasOwn(PAGE_TYPES, 'legislator')).toBe(true);
    expect(Object.hasOwn(PAGE_TYPES, 'vote')).toBe(false);
    const links = publishedLinkBuilders();
    expect(links.legislatorHref('todd-young')).toBe('/legislators/todd-young');
    expect(links.voteHref(VOTE_KEY)).toBeNull();
  });

  it('links nothing when neither family is built', () => {
    const { legislator: _legislatorRow, ...withoutLegislators } = PAGE_TYPES;
    const links = publishedLinkBuilders(withoutLegislators);
    expect(links.legislatorHref('todd-young')).toBeNull();
    expect(links.voteHref(VOTE_KEY)).toBeNull();
  });

  it('links through site-routes once the page types exist', () => {
    const links = publishedLinkBuilders({ ...PAGE_TYPES, legislator: ROW, vote: ROW });
    expect(links.legislatorHref('todd-young')).toBe(legislatorPath('todd-young'));
    expect(links.voteHref(VOTE_KEY)).toBe(votePath(VOTE_KEY));
    expect(links.voteHref(VOTE_KEY)).toBe('/votes/us/119/1/senate/372');
  });

  it('gates each family on its own row', () => {
    const { legislator: _legislatorRow, ...withoutLegislators } = PAGE_TYPES;
    const onlyVotes = publishedLinkBuilders({ ...withoutLegislators, vote: ROW });
    expect(onlyVotes.legislatorHref('todd-young')).toBeNull();
    expect(onlyVotes.voteHref(VOTE_KEY)).toBe('/votes/us/119/1/senate/372');
  });
});
