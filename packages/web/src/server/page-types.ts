/**
 * The page types of the built site, each with its JavaScript rule and weight budgets. The dist
 * audit fails on a built page that matches no type (or several), so no page escapes a budget.
 * M2-06..09 each add their row (legislator, bill, vote, lookup) as part of their acceptance criteria.
 * Adding a row also turns on links to that type (site-routes' isPageTypeBuilt).
 */
import {
  BILL_BUILT_PATH_PATTERN,
  LEGISLATOR_BUILT_PATH_PATTERN,
  LEGISLATOR_INDEX_BUILT_PATH_PATTERN,
  METHODOLOGY_BUILT_PATH_PATTERN,
  POLICY_DOCUMENT_BUILT_PATH_PATTERN,
  VOTE_BUILT_PATH_PATTERN,
} from './route-patterns.js';

/** Budgets are KiB (1,024 bytes) of gzip output at level 9 (what Caddy serves; M2-02). */
export const BYTES_PER_KIBIBYTE = 1024;

export interface PageTypeDefinition {
  /** Matched against the built file path relative to dist/client, e.g. 'index.html'. */
  readonly builtPathPattern: RegExp;
  /** False: the page must contain no <script> element at all (inline or external). */
  readonly javaScriptAllowed: boolean;
  /** gzip(HTML) + gzip(each linked same-origin stylesheet) + gzip(each module script), in KiB. */
  readonly documentBudgetKibibytes: number;
  /** Sum of woff2 files referenced by the page's stylesheets for the latin subset, in KiB. */
  readonly fontBudgetKibibytes: number;
}

/** Budgets shared by every static page type of Milestone 2 (design §3.1). */
const STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES = 60;
const FONT_BUDGET_KIBIBYTES = 40;
/** Bill pages carry official text whole; H.R. 1's CRS summary alone is 46 KiB gzip (M2-07 §0.6). Approved 2026-12-19 (Q2). */
export const BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES = 80;
/**
 * The lookup's budget (M2-09 §3.7): its form island loads the Vue runtime. The on-demand result
 * states are measured against the same row by the route integration test.
 */
const LOOKUP_DOCUMENT_BUDGET_KIBIBYTES = 90;

export const PAGE_TYPES = {
  home: {
    builtPathPattern: /^index\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
  notFound: {
    builtPathPattern: /^404\.html$/,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
  lookup: {
    builtPathPattern: /^lookup\/index\.html$/,
    javaScriptAllowed: true,
    documentBudgetKibibytes: LOOKUP_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
  /** /legislators (M2-15): every legislator by chamber; about 8 KiB of 60 (M2-15 §0 C10). */
  legislatorIndex: {
    builtPathPattern: LEGISLATOR_INDEX_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
  /** /methodology (M2-03): prose only; about 10 KiB of 60. */
  methodology: {
    builtPathPattern: METHODOLOGY_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
  /** /methodology/<document> (M2-03 fill): the contributor license agreement and the trademark policy; prose only. */
  policyDocument: {
    builtPathPattern: POLICY_DOCUMENT_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
  /** /legislators/<slug> (M2-06). */
  legislator: {
    builtPathPattern: LEGISLATOR_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
  bill: {
    builtPathPattern: BILL_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: BILL_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
  /** One per live roll call (M2-08 §3.2); the worst real page is about 13 KiB (§0.3). */
  vote: {
    builtPathPattern: VOTE_BUILT_PATH_PATTERN,
    javaScriptAllowed: false,
    documentBudgetKibibytes: STATIC_PAGE_DOCUMENT_BUDGET_KIBIBYTES,
    fontBudgetKibibytes: FONT_BUDGET_KIBIBYTES,
  },
} as const satisfies Readonly<Record<string, PageTypeDefinition>>;

export type PageTypeName = keyof typeof PAGE_TYPES;

/** The outcome of classifying one built page against a table of page types. */
export type ClassifiedPage<Name extends string = PageTypeName> =
  | { readonly kind: 'classified'; readonly pageType: Name }
  | { readonly kind: 'unclassified'; readonly relativePath: string }
  | {
      readonly kind: 'ambiguous';
      readonly relativePath: string;
      readonly matches: readonly Name[];
    };

/** Every key of a record, typed as its key union (Object.keys widens to string). */
function keysOf<Name extends string>(record: Readonly<Record<Name, unknown>>): readonly Name[] {
  return Object.keys(record) as Name[];
}

/** Classifies a built page against any page-type table. Pure. */
export function classifyBuiltPageAgainst<Name extends string>(
  relativePath: string,
  pageTypes: Readonly<Record<Name, PageTypeDefinition>>,
): ClassifiedPage<Name> {
  const matches = keysOf(pageTypes).filter((name) =>
    pageTypes[name].builtPathPattern.test(relativePath),
  );
  const [only, ...others] = matches;
  if (only === undefined) {
    return { kind: 'unclassified', relativePath };
  }
  if (others.length > 0) {
    return { kind: 'ambiguous', relativePath, matches };
  }
  return { kind: 'classified', pageType: only };
}

/**
 * Classifies a built page by its path relative to dist/client (forward slashes) against
 * PAGE_TYPES. A page that matches no type, or more than one, is a typed miss the audit fails on.
 */
export function classifyBuiltPage(relativePath: string): ClassifiedPage {
  return classifyBuiltPageAgainst(relativePath, PAGE_TYPES);
}

/** Every page type name, in declaration order. */
export const PAGE_TYPE_NAMES: readonly PageTypeName[] = keysOf(PAGE_TYPES);
