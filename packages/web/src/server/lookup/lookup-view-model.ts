/**
 * Pure: an outcome → what the page shows. Templates take these views and never decide wording; the
 * matched address stays a Secret until the one template that reveals it.
 */
import {
  type CurrentLegislator,
  type DistrictRepresentation,
  type DistrictSeat,
  describeNoMatchGuidance,
  type InvalidAddressReason,
  type MatchedAddress,
  type ResolutionMiss,
} from '@just-us/geo';
import { assertNever } from '@just-us/shared';
import { type DataFreshness, formatDisplayDate } from '../data-freshness.js';
import { isPageTypeBuilt, legislatorPath } from './legislator-links.js';
import { LOOKUP_COPY, LOOKUP_FORM_COPY } from './lookup-copy.js';
import type { LookupOutcomeKind, LookupPageOutcome, SubscriptionOffer } from './lookup-outcome.js';

export interface LegislatorHolderView {
  readonly name: string;
  readonly party: string | null;
  /** Null while the legislator page type is not built: the name renders as plain text. */
  readonly href: `/legislators/${string}` | null;
}

export interface SeatView {
  /** "U.S. Representative" | "U.S. Senator" | "State Senator" | "State Representative" */
  readonly office: string;
  /** districts.name */
  readonly districtName: string;
  /** Empty = vacancy or not yet ingested: rendered as the vacancy sentence, never hidden. */
  readonly holders: readonly LegislatorHolderView[];
}

export interface LegislatorGroupView {
  /** "In Congress" | "In the Indiana General Assembly" */
  readonly heading: string;
  readonly seats: readonly SeatView[];
}

export interface ResolvedView {
  /** Still a Secret: revealed once, in lookup-resolved.astro, the only reveal site in packages/web. */
  readonly matchedAddress: MatchedAddress;
  readonly addressListSentence: string;
  /** census2020 only. */
  readonly fallbackNote: string | null;
  /** zipCheck === 'zip-changed' only. */
  readonly zipNotice: string | null;
  /** "Legislators serving on December 11, 2026." */
  readonly asOfSentence: string;
  /** Congress, then the General Assembly. */
  readonly groups: readonly [LegislatorGroupView, LegislatorGroupView];
  readonly freshness: DataFreshness;
  /** The digest form after the list, or null for no form. */
  readonly subscriptionOffer: SubscriptionOffer | null;
}

export interface MissView {
  readonly kind: ResolutionMiss['kind'];
  readonly paragraphs: readonly string[];
  /** no-match: the two numbered steps; otherwise empty. */
  readonly steps: readonly string[];
  /** no-match: "PO boxes do not match; use the street address." */
  readonly closing: string | null;
  readonly fallbackNote: string | null;
}

/** The outcome kinds rendered as a problem page. */
export type ProblemKind = Exclude<
  LookupOutcomeKind,
  'resolved' | ResolutionMiss['kind'] | 'method-redirect' | 'query-rejected'
>;

export interface ProblemView {
  readonly kind: ProblemKind;
  readonly paragraphs: readonly string[];
  /** Invalid input only: the form is shown again with this field error and an error summary. */
  readonly fieldError: { readonly reason: InvalidAddressReason; readonly message: string } | null;
}

export type LookupPageView =
  | { readonly kind: 'resolved'; readonly title: string; readonly resolved: ResolvedView }
  | { readonly kind: 'miss'; readonly title: string; readonly miss: MissView }
  | { readonly kind: 'problem'; readonly title: string; readonly problem: ProblemView };

/** The problem kinds that show the form again (the resident can fix the input on the spot). */
export const PROBLEM_KINDS_WITH_FORM: ReadonlySet<ProblemKind> = new Set([
  'invalid-address',
  'malformed-form',
]);

const SEAT_GROUPS = {
  congress: ['congressional', 'usSenate'],
  generalAssembly: ['stateSenate', 'stateHouse'],
} as const satisfies Readonly<Record<string, readonly DistrictSeat[]>>;

/** The page's h1: the title without the "Error:" prefix that only the document title carries. */
export function headingOf(view: LookupPageView): string {
  const prefix = `${LOOKUP_FORM_COPY.errorPrefix} `;
  return view.title.startsWith(prefix) ? view.title.slice(prefix.length) : view.title;
}

function holderView(legislator: CurrentLegislator): LegislatorHolderView {
  return {
    name: legislator.displayName,
    party: legislator.party,
    href: isPageTypeBuilt('legislator') ? legislatorPath(legislator.slug) : null,
  };
}

function seatView(representation: DistrictRepresentation): SeatView {
  return {
    office: LOOKUP_COPY.resolved.offices[representation.seat],
    districtName: representation.district.name,
    holders: representation.legislators.map(holderView),
  };
}

function resolvedView(
  outcome: Extract<LookupPageOutcome, { readonly kind: 'resolved' }>,
  now: number,
): ResolvedView {
  const { resolution, legislators } = outcome.lookup;
  const groupView = (group: keyof typeof SEAT_GROUPS): LegislatorGroupView => ({
    heading: LOOKUP_COPY.resolved.groups[group],
    seats: SEAT_GROUPS[group].map((seat) => seatView(legislators.representations[seat])),
  });
  return {
    matchedAddress: resolution.matchedAddress,
    addressListSentence: LOOKUP_COPY.resolved.addressList[resolution.benchmark],
    fallbackNote: resolution.benchmark === 'census2020' ? LOOKUP_COPY.resolved.fallbackNote : null,
    zipNotice: outcome.zipCheck === 'zip-changed' ? LOOKUP_COPY.resolved.zipNotice : null,
    asOfSentence: LOOKUP_COPY.resolved.asOf(formatDisplayDate(new Date(now))),
    groups: [groupView('congress'), groupView('generalAssembly')],
    freshness: outcome.freshness,
    subscriptionOffer: outcome.subscriptionOffer,
  };
}

function missFallbackNote(miss: ResolutionMiss): string | null {
  return miss.kind !== 'no-match' && miss.benchmark === 'census2020'
    ? LOOKUP_COPY.miss.fallbackNote
    : null;
}

function missView(miss: ResolutionMiss): MissView {
  const base = { kind: miss.kind, steps: [], closing: null, fallbackNote: missFallbackNote(miss) };
  switch (miss.kind) {
    case 'no-match': {
      const guidance = describeNoMatchGuidance(miss.benchmarksTried);
      return {
        ...base,
        paragraphs: [guidance.searched, guidance.lead],
        steps: guidance.steps,
        closing: guidance.closing,
      };
    }
    case 'ambiguous':
      return { ...base, paragraphs: [LOOKUP_COPY.miss.ambiguous(miss.matchCount)] };
    case 'outside-indiana':
      return { ...base, paragraphs: [LOOKUP_COPY.miss.outsideIndiana] };
    case 'layer-missing':
      return { ...base, paragraphs: [LOOKUP_COPY.miss.layerMissing(miss.seat)] };
    case 'placeholder-district':
      return { ...base, paragraphs: [LOOKUP_COPY.miss.placeholderDistrict(miss.seat)] };
    default:
      return assertNever(miss, 'Unhandled resolution miss');
  }
}

function problemPage(
  kind: ProblemKind,
  paragraphs: readonly string[],
  fieldError: ProblemView['fieldError'] = null,
): LookupPageView {
  return {
    kind: 'problem',
    title: LOOKUP_COPY.problems.titles[kind],
    problem: { kind, paragraphs, fieldError },
  };
}

/** Pure, exhaustive over the page outcomes. `asOf.now` dates the legislator list (Indiana time). */
export function toLookupPageView(
  outcome: LookupPageOutcome,
  asOf: { readonly now: number },
): LookupPageView {
  switch (outcome.kind) {
    case 'resolved':
      return {
        kind: 'resolved',
        title: LOOKUP_COPY.resolved.title,
        resolved: resolvedView(outcome, asOf.now),
      };
    case 'miss':
      return {
        kind: 'miss',
        title: LOOKUP_COPY.miss.titles[outcome.miss.kind],
        miss: missView(outcome.miss),
      };
    case 'invalid-address': {
      const message = LOOKUP_FORM_COPY.problems[outcome.reason];
      return problemPage(outcome.kind, [], { reason: outcome.reason, message });
    }
    case 'malformed-form':
      return problemPage(outcome.kind, [LOOKUP_COPY.problems.malformedForm]);
    case 'body-too-large':
    case 'unsupported-content-type':
    case 'method-not-allowed':
      return problemPage(outcome.kind, [LOOKUP_COPY.problems.useTheForm]);
    case 'rate-limited':
      return problemPage(outcome.kind, [
        LOOKUP_COPY.problems.rateLimited(outcome.retryAfterSeconds),
      ]);
    case 'busy':
      return problemPage(outcome.kind, [LOOKUP_COPY.problems.busy]);
    case 'census-unavailable':
    case 'client-gone':
      return problemPage(outcome.kind, [LOOKUP_COPY.problems.censusUnavailable]);
    case 'census-contract-violation':
    case 'district-reference':
    case 'failed':
      return problemPage(outcome.kind, [LOOKUP_COPY.problems.error]);
    default:
      return assertNever(outcome, 'Unhandled lookup outcome');
  }
}
