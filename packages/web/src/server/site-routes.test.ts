import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES, WebRouteKeyInvalidError } from './errors.js';
import { classifyBuiltPageAgainst, PAGE_TYPES, type PageTypeDefinition } from './page-types.js';
import type { BillRouteKey, VoteRouteKey } from './read-models/route-keys.js';
import {
  BILL_BUILT_PATH_PATTERN,
  LEGISLATOR_BUILT_PATH_PATTERN,
  VOTE_BUILT_PATH_PATTERN,
} from './route-patterns.js';
import {
  assertDistinctRoutePaths,
  billPath,
  isPageTypeBuilt,
  LINKABLE_PAGE_TYPES,
  legislatorPath,
  toBillRouteParameters,
  toVoteRouteParameters,
  votePath,
} from './site-routes.js';

/** The built file of a route path under build.format 'directory'. */
function builtFileOf(path: string): string {
  return `${path.slice(1)}/index.html`;
}

/** Asserts `action` throws WebRouteKeyInvalidError for `pageType` and returns it. */
function expectRouteKeyInvalid(action: () => unknown, pageType: string): WebRouteKeyInvalidError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(WebRouteKeyInvalidError);
    const routeError = error as WebRouteKeyInvalidError;
    expect(routeError.code).toBe(WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID);
    expect(routeError.pageType).toBe(pageType);
    return routeError;
  }
  throw new Error('expected WebRouteKeyInvalidError, nothing was thrown');
}

const BILL_VECTORS: ReadonlyArray<readonly [BillRouteKey, string]> = [
  [{ level: 'federal', sessionIdentifier: '119', billType: 'hr', number: 1 }, '/bills/us/119/hr/1'],
  [{ level: 'federal', sessionIdentifier: '119', billType: 's', number: 68 }, '/bills/us/119/s/68'],
  [
    { level: 'federal', sessionIdentifier: '119', billType: 'hconres', number: 107 },
    '/bills/us/119/hconres/107',
  ],
  [
    { level: 'state', sessionIdentifier: '2026', billType: 'hb', number: 1001 },
    '/bills/in/2026/hb/1001',
  ],
  [
    { level: 'state', sessionIdentifier: '2026', billType: 'sjr', number: 1 },
    '/bills/in/2026/sjr/1',
  ],
  [
    { level: 'state', sessionIdentifier: '2018ss1', billType: 'hb', number: 1001 },
    '/bills/in/2018ss1/hb/1001',
  ],
  // Federal and Indiana H.R. stay apart by jurisdiction.
  [{ level: 'state', sessionIdentifier: '2026', billType: 'hr', number: 1 }, '/bills/in/2026/hr/1'],
];

const HOUSE_119_2_100: VoteRouteKey = {
  level: 'federal',
  chamber: 'house',
  sessionIdentifier: '119',
  congressSession: 2,
  rollCallNumber: 100,
  sourceId: '119-2-100',
};

const VOTE_VECTORS: ReadonlyArray<readonly [VoteRouteKey, string]> = [
  [HOUSE_119_2_100, '/votes/us/119/2/house/100'],
  [
    {
      level: 'federal',
      chamber: 'senate',
      sessionIdentifier: '119',
      congressSession: 2,
      rollCallNumber: 244,
      sourceId: '119-2-00244',
    },
    '/votes/us/119/2/senate/244',
  ],
  [
    {
      level: 'state',
      chamber: 'senate',
      sessionIdentifier: '2026',
      congressSession: null,
      rollCallNumber: 231,
      sourceId: 'in:2026:senate:rc:231',
    },
    '/votes/in/2026/senate/231',
  ],
  [
    {
      level: 'state',
      chamber: 'house',
      sessionIdentifier: '2026',
      congressSession: null,
      rollCallNumber: null,
      sourceId: 'in:2026:house:h:0123456789abcdef',
    },
    '/votes/in/2026/house/h-0123456789abcdef',
  ],
  [
    {
      level: 'state',
      chamber: 'house',
      sessionIdentifier: '2018ss1',
      congressSession: null,
      rollCallNumber: 5,
      sourceId: 'in:2018ss1:house:rc:5',
    },
    '/votes/in/2018ss1/house/5',
  ],
];

const LEGISLATOR_VECTORS: ReadonlyArray<readonly [string, string]> = [
  ['todd-young', '/legislators/todd-young'],
  ['andre-carson', '/legislators/andre-carson'],
  ['a1', '/legislators/a1'],
];

describe('legislatorPath', () => {
  it.each(LEGISLATOR_VECTORS)('%s → %s', (slug, path) => {
    expect(legislatorPath(slug)).toBe(path);
  });

  it.each(['Todd-Young', 'todd/young', '..', '', '-todd', 'todd-', 'todd--young', 'todd young'])(
    'throws WEB_ROUTE_KEY_INVALID on %j',
    (slug) => {
      expectRouteKeyInvalid(() => legislatorPath(slug), 'legislator');
    },
  );
});

describe('billPath', () => {
  it.each(BILL_VECTORS)('%o → %s', (key, path) => {
    expect(billPath(key)).toBe(path);
  });

  it.each<readonly [string, Partial<BillRouteKey>]>([
    ['an upper-case session', { sessionIdentifier: '2018SS1' }],
    ['a padded session', { sessionIdentifier: '2026 ' }],
    ['a session with a slash', { sessionIdentifier: '2026/..' }],
    ['an empty session', { sessionIdentifier: '' }],
    ['a dotted bill type', { billType: 'h.r.' }],
    ['a bill type with digits', { billType: 'hr1' }],
    ['an upper-case bill type', { billType: 'HB' }],
    ['number 0', { number: 0 }],
    ['a negative number', { number: -1 }],
    ['a fractional number', { number: 1.5 }],
  ])('throws WEB_ROUTE_KEY_INVALID on %s', (_name, change) => {
    const key: BillRouteKey = {
      level: 'state',
      sessionIdentifier: '2026',
      billType: 'hb',
      number: 1001,
      ...change,
    };
    const error = expectRouteKeyInvalid(() => billPath(key), 'bill');
    expect(error.context['key']).toContain('state');
  });

  it('round-trips through the route parameters', () => {
    for (const [key, path] of BILL_VECTORS) {
      const parameters = toBillRouteParameters(key);
      expect(
        `/bills/${parameters.jurisdiction}/${parameters.session}/${parameters.type}/${parameters.number}`,
      ).toBe(path);
      expect(Object.values(parameters).every((value) => typeof value === 'string')).toBe(true);
    }
  });
});

describe('votePath', () => {
  it.each(VOTE_VECTORS)('%o → %s', (key, path) => {
    expect(votePath(key)).toBe(path);
  });

  it.each<readonly [string, VoteRouteKey]>([
    ['a federal vote without a congress session', { ...HOUSE_119_2_100, congressSession: null }],
    ['a federal vote in congress session 3', { ...HOUSE_119_2_100, congressSession: 3 }],
    ['a federal vote without a roll call', { ...HOUSE_119_2_100, rollCallNumber: null }],
    ['a federal roll call 0', { ...HOUSE_119_2_100, rollCallNumber: 0 }],
    ['a padded session', { ...HOUSE_119_2_100, sessionIdentifier: '2026 ' }],
    [
      'an Indiana vote with a congress session',
      {
        level: 'state',
        chamber: 'senate',
        sessionIdentifier: '2026',
        congressSession: 1,
        rollCallNumber: 231,
        sourceId: 'in:2026:senate:rc:231',
      },
    ],
    [
      'an Indiana vote with neither roll call nor hash id',
      {
        level: 'state',
        chamber: 'senate',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:senate:rc:231',
      },
    ],
    [
      'a hash id of another chamber',
      {
        level: 'state',
        chamber: 'senate',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789abcdef',
      },
    ],
    [
      'a hash id of another session',
      {
        level: 'state',
        chamber: 'house',
        sessionIdentifier: '2027',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789abcdef',
      },
    ],
    [
      'a short hash',
      {
        level: 'state',
        chamber: 'house',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123',
      },
    ],
  ])('throws WEB_ROUTE_KEY_INVALID on %s', (_name, key) => {
    const error = expectRouteKeyInvalid(() => votePath(key), 'vote');
    expect(error.context['key']).toContain(key.sourceId);
  });

  it('round-trips through the rest parameter', () => {
    for (const [key, path] of VOTE_VECTORS) {
      expect(`/votes/${toVoteRouteParameters(key).vote}`).toBe(path);
    }
  });
});

describe('built-path patterns', () => {
  const OWN_PATTERNS = {
    legislator: LEGISLATOR_BUILT_PATH_PATTERN,
    bill: BILL_BUILT_PATH_PATTERN,
    vote: VOTE_BUILT_PATH_PATTERN,
  } as const;
  const builtFiles = {
    legislator: LEGISLATOR_VECTORS.map(([slug]) => builtFileOf(legislatorPath(slug))),
    bill: BILL_VECTORS.map(([key]) => builtFileOf(billPath(key))),
    vote: VOTE_VECTORS.map(([key]) => builtFileOf(votePath(key))),
  } as const;

  it('match the built file of every path their function makes, and only those', () => {
    for (const ownType of Object.values(LINKABLE_PAGE_TYPES)) {
      for (const file of builtFiles[ownType]) {
        for (const patternType of Object.values(LINKABLE_PAGE_TYPES)) {
          expect(OWN_PATTERNS[patternType].test(file), `${patternType} on ${file}`).toBe(
            patternType === ownType,
          );
        }
      }
    }
  });

  it('never match the home page, the 404 page or index pages of a family', () => {
    for (const file of ['index.html', '404.html', 'legislators/index.html', 'bills/index.html']) {
      for (const pattern of Object.values(OWN_PATTERNS)) {
        expect(pattern.test(file), `${String(pattern)} on ${file}`).toBe(false);
      }
    }
  });

  it('classify every path uniquely once the page cards add their PAGE_TYPES rows', () => {
    const row = (builtPathPattern: RegExp): PageTypeDefinition => ({
      builtPathPattern,
      javaScriptAllowed: false,
      documentBudgetKibibytes: 60,
      fontBudgetKibibytes: 40,
    });
    const future = {
      ...PAGE_TYPES,
      legislator: row(LEGISLATOR_BUILT_PATH_PATTERN),
      bill: row(BILL_BUILT_PATH_PATTERN),
      vote: row(VOTE_BUILT_PATH_PATTERN),
    };
    for (const pageType of Object.values(LINKABLE_PAGE_TYPES)) {
      for (const file of builtFiles[pageType]) {
        expect(classifyBuiltPageAgainst(file, future)).toEqual({ kind: 'classified', pageType });
      }
    }
    expect(classifyBuiltPageAgainst('index.html', future)).toEqual({
      kind: 'classified',
      pageType: 'home',
    });
  });
});

describe('isPageTypeBuilt', () => {
  it('follows PAGE_TYPES', () => {
    for (const pageType of Object.values(LINKABLE_PAGE_TYPES)) {
      expect(isPageTypeBuilt(pageType)).toBe(Object.hasOwn(PAGE_TYPES, pageType));
    }
  });

  it('is true exactly for the types a page-type table has', () => {
    const withBills = {
      home: PAGE_TYPES.home,
      bill: { ...PAGE_TYPES.home, builtPathPattern: BILL_BUILT_PATH_PATTERN },
    };
    expect(isPageTypeBuilt('bill', withBills)).toBe(true);
    expect(isPageTypeBuilt('legislator', withBills)).toBe(false);
    expect(isPageTypeBuilt('vote', withBills)).toBe(false);
  });
});

describe('assertDistinctRoutePaths', () => {
  it('accepts distinct paths, and no paths', () => {
    expect(() =>
      assertDistinctRoutePaths('bill', [
        { path: '/bills/us/119/hr/1', describe: 'hr-1-119' },
        { path: '/bills/in/2026/hb/1', describe: 'hb-1-2026' },
      ]),
    ).not.toThrow();
    expect(() => assertDistinctRoutePaths('vote', [])).not.toThrow();
  });

  it('throws naming both keys and the shared path', () => {
    const error = expectRouteKeyInvalid(
      () =>
        assertDistinctRoutePaths('vote', [
          { path: '/votes/in/2026/house/1', describe: 'openstates in:2026:house:rc:1' },
          { path: '/votes/in/2026/house/2', describe: 'openstates in:2026:house:rc:2' },
          { path: '/votes/in/2026/house/1', describe: 'manual duplicate-1' },
        ]),
      'vote',
    );
    expect(error.message).toContain('openstates in:2026:house:rc:1');
    expect(error.message).toContain('manual duplicate-1');
    expect(error.message).toContain('/votes/in/2026/house/1');
  });
});
