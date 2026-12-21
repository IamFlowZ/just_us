/**
 * The one module every page links through: the path of each detail page from its natural key, the
 * Astro route parameters, and link gating by page type. Paths carry no internal ids (schema rule 1)
 * and every function is pure. A key that cannot form a path is a programmer error or data drift, so
 * it throws WebRouteKeyInvalidError and the build stops.
 */
import type { GovernmentLevel } from '@just-us/db';
import { WebRouteKeyInvalidError } from './errors.js';
import { PAGE_TYPES, type PageTypeDefinition } from './page-types.js';
import type { BillRouteKey, VoteRouteKey } from './read-models/route-keys.js';
import {
  BILL_TYPE_PATTERN_SOURCE,
  SESSION_IDENTIFIER_PATTERN_SOURCE,
  SLUG_PATTERN_SOURCE,
} from './route-patterns.js';

/** The detail-page types other pages link to. Each name is the PAGE_TYPES row its card adds. */
export const LINKABLE_PAGE_TYPES = {
  legislator: 'legislator',
  bill: 'bill',
  vote: 'vote',
} as const;
export type LinkablePageType = (typeof LINKABLE_PAGE_TYPES)[keyof typeof LINKABLE_PAGE_TYPES];

/** URL segment per level: the jurisdiction's postal code, lower case (MVP: federal and Indiana). */
export const JURISDICTION_SEGMENTS = { federal: 'us', state: 'in' } as const satisfies Record<
  GovernmentLevel,
  string
>;
export type JurisdictionSegment = (typeof JURISDICTION_SEGMENTS)[GovernmentLevel];

/** Federal roll calls are numbered per session of a Congress: 1 or 2. */
const FEDERAL_CONGRESS_SESSIONS: ReadonlySet<number> = new Set([1, 2]);

const SLUG_PATTERN = new RegExp(`^${SLUG_PATTERN_SOURCE}$`);
const SESSION_IDENTIFIER_PATTERN = new RegExp(`^${SESSION_IDENTIFIER_PATTERN_SOURCE}$`);
const BILL_TYPE_PATTERN = new RegExp(`^${BILL_TYPE_PATTERN_SOURCE}$`);
/** Indiana's fallback vote id when Open States gives no roll-call number (M1-06): session, chamber, 16 hex. */
const INDIANA_HASH_SOURCE_ID = /^in:([a-z0-9]+):(house|senate):h:([0-9a-f]{16})$/;

/** The legislators index (M2-15). Always built, so links to it need no gating. */
export const LEGISLATOR_INDEX_PATH = '/legislators' as const;

/** The methodology page (M2-03). Always built, so links to it need no gating. */
export const METHODOLOGY_PATH = '/methodology' as const;

/** The contributor license agreement, published under the methodology page (M2-03 fill). Always built. */
export const CONTRIBUTOR_LICENSE_AGREEMENT_PATH =
  '/methodology/contributor-license-agreement' as const;

/** The trademark and fork policy, published under the methodology page (M2-03 fill). Always built. */
export const TRADEMARK_POLICY_PATH = '/methodology/trademark-policy' as const;

const LEGISLATORS_PREFIX = '/legislators/';
const BILLS_PREFIX = '/bills/';
const VOTES_PREFIX = '/votes/';

function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

/** '/legislators/todd-young'. Throws WebRouteKeyInvalidError outside SLUG_PATTERN_SOURCE. */
export function legislatorPath(slug: string): `/legislators/${string}` {
  if (!SLUG_PATTERN.test(slug)) {
    throw new WebRouteKeyInvalidError(
      LINKABLE_PAGE_TYPES.legislator,
      JSON.stringify(slug),
      `the slug must match ${SLUG_PATTERN_SOURCE}`,
    );
  }
  return `${LEGISLATORS_PREFIX}${slug}`;
}

/** Astro's parameters of a bill route `bills/[jurisdiction]/[session]/[type]/[number]`. */
export interface BillRouteParameters {
  readonly jurisdiction: JurisdictionSegment;
  readonly session: string;
  readonly type: string;
  readonly number: string;
}

/** The route parameters of a bill page (strings, as getStaticPaths requires). Throws WebRouteKeyInvalidError. */
export function toBillRouteParameters(key: BillRouteKey): BillRouteParameters {
  const invalid = (problem: string): WebRouteKeyInvalidError =>
    new WebRouteKeyInvalidError(LINKABLE_PAGE_TYPES.bill, describeBillRouteKey(key), problem);
  if (!SESSION_IDENTIFIER_PATTERN.test(key.sessionIdentifier)) {
    throw invalid(`the session identifier must match ${SESSION_IDENTIFIER_PATTERN_SOURCE}`);
  }
  if (!BILL_TYPE_PATTERN.test(key.billType)) {
    throw invalid(`the bill type must match ${BILL_TYPE_PATTERN_SOURCE}`);
  }
  if (!isPositiveInteger(key.number)) {
    throw invalid('the bill number must be a positive integer');
  }
  return {
    jurisdiction: JURISDICTION_SEGMENTS[key.level],
    session: key.sessionIdentifier,
    type: key.billType,
    number: String(key.number),
  };
}

/** '/bills/us/119/hr/1' | '/bills/in/2026/hb/1001' (M2-07 §3.2). Throws WebRouteKeyInvalidError. */
export function billPath(key: BillRouteKey): `/bills/${string}` {
  const parameters = toBillRouteParameters(key);
  return `${BILLS_PREFIX}${parameters.jurisdiction}/${parameters.session}/${parameters.type}/${parameters.number}`;
}

/** The segments after '/votes/', from the key's columns (M2-08 §3.1). */
function voteRouteSegments(key: VoteRouteKey): readonly string[] {
  const invalid = (problem: string): WebRouteKeyInvalidError =>
    new WebRouteKeyInvalidError(LINKABLE_PAGE_TYPES.vote, describeVoteRouteKey(key), problem);
  if (!SESSION_IDENTIFIER_PATTERN.test(key.sessionIdentifier)) {
    throw invalid(`the session identifier must match ${SESSION_IDENTIFIER_PATTERN_SOURCE}`);
  }
  if (key.level === 'federal') {
    if (key.congressSession === null || !FEDERAL_CONGRESS_SESSIONS.has(key.congressSession)) {
      throw invalid('a federal roll call needs a congress session of 1 or 2');
    }
    if (key.rollCallNumber === null || !isPositiveInteger(key.rollCallNumber)) {
      throw invalid('a federal roll call needs a positive roll-call number');
    }
    return [
      JURISDICTION_SEGMENTS.federal,
      key.sessionIdentifier,
      String(key.congressSession),
      key.chamber,
      String(key.rollCallNumber),
    ];
  }
  if (key.congressSession !== null) {
    throw invalid('an Indiana roll call has no congress session');
  }
  if (key.rollCallNumber !== null) {
    if (!isPositiveInteger(key.rollCallNumber)) {
      throw invalid('the roll-call number must be a positive integer');
    }
    return [
      JURISDICTION_SEGMENTS.state,
      key.sessionIdentifier,
      key.chamber,
      String(key.rollCallNumber),
    ];
  }
  const hashMatch = INDIANA_HASH_SOURCE_ID.exec(key.sourceId);
  if (hashMatch === null) {
    throw invalid('an Indiana roll call without a number needs a hash source id');
  }
  const [, hashSession, hashChamber, hash] = hashMatch;
  if (hashSession !== key.sessionIdentifier || hashChamber !== key.chamber) {
    throw invalid("the hash source id's session and chamber differ from the vote's");
  }
  return [JURISDICTION_SEGMENTS.state, key.sessionIdentifier, key.chamber, `h-${hash}`];
}

/** The `[...vote]` rest parameter of a vote route: 'us/119/2/senate/244'. Throws WebRouteKeyInvalidError. */
export function toVoteRouteParameters(key: VoteRouteKey): { readonly vote: string } {
  return { vote: voteRouteSegments(key).join('/') };
}

/**
 * '/votes/us/119/2/senate/244' | '/votes/in/2026/senate/231' | '/votes/in/2026/house/h-<16 hex>'.
 * Numbers are unpadded (Senate 00244 → 244). Throws WebRouteKeyInvalidError on an impossible key.
 */
export function votePath(key: VoteRouteKey): `/votes/${string}` {
  return `${VOTES_PREFIX}${toVoteRouteParameters(key).vote}`;
}

/**
 * True when PAGE_TYPES has a row for the type, so links to it resolve in the built site (M2-06 §3.2
 * link gating: M2-06, M2-07 and M2-08 can merge in any order). `pageTypes` exists for tests.
 */
export function isPageTypeBuilt(
  pageType: LinkablePageType,
  pageTypes: Readonly<Record<string, PageTypeDefinition>> = PAGE_TYPES,
): boolean {
  return Object.hasOwn(pageTypes, pageType);
}

/** One page's path and a log-safe description of its key, for assertDistinctRoutePaths. */
export interface DescribedRoutePath {
  readonly path: string;
  readonly describe: string;
}

/**
 * Throws WebRouteKeyInvalidError naming both keys when two pages of one type share a path. The
 * natural keys are unique only in practice, so every route checks its whole set once per build.
 */
export function assertDistinctRoutePaths(
  pageType: LinkablePageType,
  paths: readonly DescribedRoutePath[],
): void {
  const firstByPath = new Map<string, string>();
  for (const { path, describe } of paths) {
    const earlier = firstByPath.get(path);
    if (earlier !== undefined) {
      throw new WebRouteKeyInvalidError(
        pageType,
        `${earlier} and ${describe}`,
        `both resolve to ${path}`,
      );
    }
    firstByPath.set(path, describe);
  }
}

/** 'federal 119 hr 1': a log-safe description of a bill key. */
export function describeBillRouteKey(key: BillRouteKey): string {
  return `${key.level} ${key.sessionIdentifier} ${key.billType} ${key.number}`;
}

/** The vote's stored id plus its session: a log-safe description of a vote key. */
export function describeVoteRouteKey(key: VoteRouteKey): string {
  return `${key.level} ${key.chamber} ${key.sessionIdentifier} ${key.sourceId}`;
}
