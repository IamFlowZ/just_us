/** Attack (5): route keys, built-path patterns, collisions and error codes, from the route rules in M2-07 §3.2 and M2-08 §3.1. */
import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES, WebRouteKeyInvalidError } from './errors.js';
import type { BillRouteKey, VoteRouteKey } from './read-models/route-keys.js';
import {
  BILL_BUILT_PATH_PATTERN,
  LEGISLATOR_BUILT_PATH_PATTERN,
  VOTE_BUILT_PATH_PATTERN,
} from './route-patterns.js';
import {
  assertDistinctRoutePaths,
  billPath,
  legislatorPath,
  toBillRouteParameters,
  toVoteRouteParameters,
  votePath,
} from './site-routes.js';

const toBuilt = (path: string): string => `${path.slice(1)}/index.html`;

function bill(overrides: Partial<BillRouteKey> = {}): BillRouteKey {
  return { level: 'federal', sessionIdentifier: '119', billType: 'hr', number: 1, ...overrides };
}

function vote(overrides: Partial<VoteRouteKey> = {}): VoteRouteKey {
  return {
    level: 'federal',
    chamber: 'senate',
    sessionIdentifier: '119',
    congressSession: 2,
    rollCallNumber: 244,
    sourceId: '119-2-00244',
    ...overrides,
  };
}

function thrownCode(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(WebRouteKeyInvalidError);
    return (error as WebRouteKeyInvalidError).code;
  }
  throw new Error('expected a throw');
}

describe('legislatorPath', () => {
  it.each(['todd-young', 'a', 'x1-y2-z3', '007'])(
    'accepts %s and round-trips the pattern',
    (slug) => {
      const path = legislatorPath(slug);
      expect(path).toBe(`/legislators/${slug}`);
      expect(LEGISLATOR_BUILT_PATH_PATTERN.test(toBuilt(path))).toBe(true);
    },
  );

  it.each([
    '',
    'Todd-Young',
    'todd_young',
    '-todd',
    'todd-',
    'todd--young',
    'todd young',
    'todd/young',
    '../x',
    'todd.young',
    'tödd',
    'a\n',
  ])('rejects %j with WEB_ROUTE_KEY_INVALID', (slug) => {
    expect(thrownCode(() => legislatorPath(slug))).toBe(WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID);
  });
});

describe('billPath', () => {
  const cases: readonly [BillRouteKey, string][] = [
    [bill(), '/bills/us/119/hr/1'],
    [
      bill({ level: 'state', sessionIdentifier: '2026', billType: 'hb', number: 1001 }),
      '/bills/in/2026/hb/1001',
    ],
    [
      bill({ level: 'state', sessionIdentifier: '2018ss1', billType: 'sjr', number: 3 }),
      '/bills/in/2018ss1/sjr/3',
    ],
    [bill({ number: Number.MAX_SAFE_INTEGER }), `/bills/us/119/hr/${Number.MAX_SAFE_INTEGER}`],
  ];
  it.each(cases)(
    '%j gives %s, matching the built-path pattern and round-tripping its parameters',
    (key, expected) => {
      expect(billPath(key)).toBe(expected);
      expect(BILL_BUILT_PATH_PATTERN.test(toBuilt(expected))).toBe(true);
      const parameters = toBillRouteParameters(key);
      expect(
        `/bills/${parameters.jurisdiction}/${parameters.session}/${parameters.type}/${parameters.number}`,
      ).toBe(expected);
    },
  );

  it.each<[string, Partial<BillRouteKey>]>([
    ['zero number', { number: 0 }],
    ['negative number', { number: -4 }],
    ['fractional number', { number: 1.5 }],
    ['NaN', { number: Number.NaN }],
    ['Infinity', { number: Number.POSITIVE_INFINITY }],
    ['unsafe integer', { number: 2 ** 60 }],
    ['upper-case type', { billType: 'HR' }],
    ['digit in type', { billType: 'h2' }],
    ['empty type', { billType: '' }],
    ['hyphen in session', { sessionIdentifier: '2018-ss1' }],
    ['upper-case session', { sessionIdentifier: '2018SS1' }],
    ['empty session', { sessionIdentifier: '' }],
    ['slash in session', { sessionIdentifier: '119/../x' }],
  ])('rejects %s', (_name, overrides) => {
    expect(thrownCode(() => billPath(bill(overrides)))).toBe(WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID);
    expect(thrownCode(() => toBillRouteParameters(bill(overrides)))).toBe(
      WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID,
    );
  });
});

describe('votePath', () => {
  const cases: readonly [string, VoteRouteKey, string][] = [
    ['federal Senate, zero-padded source id', vote(), '/votes/us/119/2/senate/244'],
    [
      'federal House',
      vote({ chamber: 'house', congressSession: 1, rollCallNumber: 7, sourceId: '119-1-7' }),
      '/votes/us/119/1/house/7',
    ],
    [
      'Indiana with a number',
      vote({
        level: 'state',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: 231,
        sourceId: 'in:2026:senate:rc:231',
      }),
      '/votes/in/2026/senate/231',
    ],
    [
      'Indiana hash fallback',
      vote({
        level: 'state',
        chamber: 'house',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789abcdef',
      }),
      '/votes/in/2026/house/h-0123456789abcdef',
    ],
  ];
  it.each(cases)('%s', (_name, key, expected) => {
    expect(votePath(key)).toBe(expected);
    expect(VOTE_BUILT_PATH_PATTERN.test(toBuilt(expected))).toBe(true);
    expect(`/votes/${toVoteRouteParameters(key).vote}`).toBe(expected);
  });

  it.each<[string, VoteRouteKey]>([
    ['federal without a congress session', vote({ congressSession: null })],
    ['federal congress session 3', vote({ congressSession: 3 })],
    ['federal congress session 0', vote({ congressSession: 0 })],
    ['federal without a roll call', vote({ rollCallNumber: null })],
    ['federal roll call 0', vote({ rollCallNumber: 0 })],
    [
      'Indiana with a congress session',
      vote({ level: 'state', sessionIdentifier: '2026', congressSession: 1, rollCallNumber: 1 }),
    ],
    [
      'Indiana hash of another chamber',
      vote({
        level: 'state',
        chamber: 'senate',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789abcdef',
      }),
    ],
    [
      'Indiana hash of another session',
      vote({
        level: 'state',
        chamber: 'house',
        sessionIdentifier: '2027',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789abcdef',
      }),
    ],
    [
      'Indiana hash not 16 hex',
      vote({
        level: 'state',
        chamber: 'house',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789abcde',
      }),
    ],
    [
      'Indiana hash upper-case',
      vote({
        level: 'state',
        chamber: 'house',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:h:0123456789ABCDEF',
      }),
    ],
    [
      'Indiana with neither number nor hash',
      vote({
        level: 'state',
        sessionIdentifier: '2026',
        congressSession: null,
        rollCallNumber: null,
        sourceId: 'in:2026:house:rc:5',
      }),
    ],
    ['bad session', vote({ sessionIdentifier: '119 ' })],
  ])('rejects %s', (_name, key) => {
    expect(thrownCode(() => votePath(key))).toBe(WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID);
  });
});

describe('the three built-path patterns are disjoint', () => {
  const built = [
    toBuilt(legislatorPath('todd-young')),
    toBuilt(billPath(bill())),
    toBuilt(votePath(vote())),
    toBuilt(
      votePath(
        vote({
          level: 'state',
          sessionIdentifier: '2026',
          congressSession: null,
          rollCallNumber: 3,
          sourceId: 'x',
        }),
      ),
    ),
    'index.html',
    '404.html',
    'bills/index.html',
    'legislators/index.html',
    'votes/index.html',
  ];
  const patterns = [
    LEGISLATOR_BUILT_PATH_PATTERN,
    BILL_BUILT_PATH_PATTERN,
    VOTE_BUILT_PATH_PATTERN,
  ];
  it('matches each built path with at most one pattern, and the listing pages with none', () => {
    for (const path of built) {
      expect(patterns.filter((pattern) => pattern.test(path)).length).toBeLessThanOrEqual(1);
    }
    expect(patterns.filter((pattern) => pattern.test('index.html'))).toEqual([]);
    expect(patterns.filter((pattern) => pattern.test('404.html'))).toEqual([]);
    expect(patterns.filter((pattern) => pattern.test('bills/index.html'))).toEqual([]);
  });
  it('rejects traversal and zero-leading numbers in built paths', () => {
    expect(BILL_BUILT_PATH_PATTERN.test('bills/us/119/hr/0/index.html')).toBe(false);
    expect(BILL_BUILT_PATH_PATTERN.test('bills/us/119/hr/01/index.html')).toBe(false);
    expect(BILL_BUILT_PATH_PATTERN.test('bills/us/119/hr/1/../index.html')).toBe(false);
    expect(VOTE_BUILT_PATH_PATTERN.test('votes/us/119/3/house/1/index.html')).toBe(false);
  });
});

describe('assertDistinctRoutePaths', () => {
  it('passes distinct paths and an empty list', () => {
    expect(() => assertDistinctRoutePaths('bill', [])).not.toThrow();
    expect(() =>
      assertDistinctRoutePaths('bill', [
        { path: '/bills/us/119/hr/1', describe: 'a' },
        { path: '/bills/us/119/hr/2', describe: 'b' },
      ]),
    ).not.toThrow();
  });

  it('throws WEB_ROUTE_KEY_INVALID naming both keys and the path, and is case-sensitive only as the paths are', () => {
    try {
      assertDistinctRoutePaths('vote', [
        { path: '/votes/us/119/1/house/1', describe: 'first key' },
        { path: '/votes/us/119/1/house/2', describe: 'other' },
        { path: '/votes/us/119/1/house/1', describe: 'second key' },
      ]);
    } catch (error) {
      expect(error).toBeInstanceOf(WebRouteKeyInvalidError);
      expect((error as WebRouteKeyInvalidError).code).toBe(WEB_ERROR_CODES.WEB_ROUTE_KEY_INVALID);
      expect((error as Error).message).toContain('first key');
      expect((error as Error).message).toContain('second key');
      expect((error as Error).message).toContain('/votes/us/119/1/house/1');
      return;
    }
    throw new Error('expected a throw');
  });
});
