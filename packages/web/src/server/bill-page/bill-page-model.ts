/**
 * The bill page model (M2-07 §3.3): a pure function from M2-05's BillPageView to everything the
 * templates print. Ordering, duplicate collapsing, labels, link choice and the official-summary
 * guard happen here; templates only interpolate.
 */
import type { GovernmentLevel } from '@just-us/db';
import { type DisplayDate, toDisplayDate } from '../calendar-dates.js';
import { WebStoredDataInvalidError } from '../errors.js';
import type {
  BillActionView,
  BillPageView,
  BillRollCallView,
  BillSponsorshipView,
  BillVersionView,
  FederalSponsorView,
} from '../read-models/bill-page-view.js';
import type { SponsorshipRole } from '../read-models/sponsorship-roles.js';
import { billPath } from '../site-routes.js';
import {
  contextLine,
  cosponsorCountSentence,
  documentTitle,
  INDIANA_RESULT_TEXT,
  joinedNote,
  officialPageLabel,
  sessionPhrase,
  tallyText,
  versionLinkLabel,
  withdrewNote,
} from './bill-page-copy.js';
import {
  billTypeName,
  CHAMBER_NAMES,
  federalMemberTitle,
  INDIANA_SPONSOR_ROLE_HEADINGS,
  INDIANA_SPONSOR_ROLE_ORDER,
  partyName,
  stateName,
} from './bill-vocabulary.js';
import { type OfficialSummaryBlock, selectOfficialSummary } from './official-summary.js';
import type { PublishedLinkBuilders } from './published-link-builders.js';

/** Search snippets stop around here; longer titles are cut at a word boundary (metadata only). */
export const META_DESCRIPTION_MAX_CHARACTERS = 155;
const ELLIPSIS = '…';
/** The public-law (or private-law) version: Congress.gov lists it last by sequence (M2-07 §0.4). */
const LAW_VERSION_SOURCE_KEY = /^(?:PLAW-|type:(?:public|private)-law$)/;

export interface BillPageModel {
  readonly path: `/bills/${string}`;
  /** 'H.R. 1, 119th Congress'; the layout adds ' | just us'. */
  readonly documentTitle: string;
  /** The h1: the identifier only; the title is the lead paragraph (§4.2). */
  readonly heading: string;
  readonly metaDescription: string;
  /** 'A House bill in the 119th Congress, introduced May 20, 2025.' */
  readonly contextLine: string;
  readonly title: string;
  /** Null when absent or equal to the title. */
  readonly officialTitle: string | null;
  readonly officialPage: { readonly url: string; readonly label: string } | null;
  readonly latestAction: { readonly date: DisplayDate; readonly description: string } | null;
  readonly summary: OfficialSummaryBlock;
  readonly sponsors: SponsorsModel;
  /** Newest first (M2-05's order). */
  readonly rollCalls: readonly RollCallRowModel[];
  /** Oldest first; the last is flagged latest. */
  readonly versions: readonly VersionItemModel[];
  /** Newest first; federal duplicates collapsed. */
  readonly actions: readonly ActionRowModel[];
  /** Indiana pages add the source-limits note to the no-votes sentence. */
  readonly isFederal: boolean;
}

export type SponsorsModel =
  | {
      readonly kind: 'federal';
      readonly sponsor: PersonLinkModel;
      readonly cosponsorCount: number;
      readonly cosponsorCountText: string;
      readonly indianaCosponsors: readonly PersonLinkModel[];
    }
  /** Discovered from a listing, detail not fetched yet (orchestrator amendment, 2026-12-19). */
  | { readonly kind: 'federalPending' }
  | {
      readonly kind: 'state';
      /** Fixed role order; empty groups omitted; within a group by family name, then display name. */
      readonly groups: readonly SponsorGroupModel[];
    };

export interface SponsorGroupModel {
  readonly role: SponsorshipRole;
  readonly heading: string;
  readonly people: readonly PersonLinkModel[];
}

export interface PersonLinkModel {
  readonly name: string;
  /** '(Republican)' | '(Republican, Texas, District 19)' */
  readonly detail: string | null;
  /** 'joined July 2, 2025, withdrew on July 22, 2026' */
  readonly note: string | null;
  /** Null → plain text (the legislator page family is not built, or the sponsor is not ours). */
  readonly href: string | null;
}

export interface RollCallRowModel {
  readonly date: DisplayDate;
  readonly chamberName: string;
  /** 'On the Amendment (S.Amdt. 2817)' */
  readonly question: string;
  readonly description: string | null;
  readonly href: string | null;
  /** Federal: the source text; Indiana: 'Passed' | 'Failed' from `passed`. */
  readonly resultText: string;
  readonly tallyText: string;
}

export interface VersionLinkModel {
  readonly url: string;
  readonly label: string;
}

export interface VersionItemModel {
  readonly name: string;
  readonly date: DisplayDate | null;
  readonly isLatest: boolean;
  /** At most two: HTML first, then PDF. Empty → the 'no public link yet' sentence. */
  readonly links: readonly VersionLinkModel[];
}

export interface ActionRowModel {
  readonly date: DisplayDate;
  /** Null → '—' with a visually hidden 'Not listed'. */
  readonly chamberName: string | null;
  readonly description: string;
}

export type ReaderMediaType = 'text/html' | 'application/pdf';
const READER_MEDIA_TYPES = [
  'text/html',
  'application/pdf',
] as const satisfies readonly ReaderMediaType[];

/** The only URL schemes a stored link may be rendered with; anything else is never an href. */
const READER_URL_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** True for an absolute http(s) URL. `javascript:`, `data:`, relative and unparsable URLs are not. */
export function isReaderUrl(url: string): boolean {
  if (!URL.canParse(url)) {
    return false;
  }
  return READER_URL_PROTOCOLS.has(new URL(url).protocol);
}

/** Roles each level stores (M2-05 closes the vocabulary; the page refuses anything else too). */
const FEDERAL_SPONSORSHIP_ROLES: ReadonlySet<SponsorshipRole> = new Set(['sponsor', 'cosponsor']);
const INDIANA_SPONSORSHIP_ROLES: ReadonlySet<SponsorshipRole> = new Set(INDIANA_SPONSOR_ROLE_ORDER);

const compareText = (left: string, right: string): number => left.localeCompare(right, 'en');

/** Federal: sequence descending with the law version last; Indiana: sequence ascending. Pure. */
export function orderVersions(
  level: GovernmentLevel,
  versions: readonly BillVersionView[],
): readonly BillVersionView[] {
  if (level === 'state') {
    return versions.toSorted((left, right) => left.sequence - right.sequence);
  }
  const isLaw = (version: BillVersionView): number =>
    LAW_VERSION_SOURCE_KEY.test(version.sourceKey) ? 1 : 0;
  return versions.toSorted(
    (left, right) => isLaw(left) - isLaw(right) || right.sequence - left.sequence,
  );
}

/**
 * Newest first: acted_on descending, then the source's order within a day turned into time order
 * (federal sequence ascending is newest first; Indiana sequence descending). Pure.
 */
export function orderActionsNewestFirst(
  level: GovernmentLevel,
  actions: readonly BillActionView[],
): readonly BillActionView[] {
  const withinDay =
    level === 'federal'
      ? (left: BillActionView, right: BillActionView) => left.sequence - right.sequence
      : (left: BillActionView, right: BillActionView) => right.sequence - left.sequence;
  return actions.toSorted(
    (left, right) =>
      (left.actedOn < right.actedOn ? 1 : left.actedOn > right.actedOn ? -1 : 0) ||
      withinDay(left, right),
  );
}

/**
 * Collapses actions with the same acted_on and description into the first of them, which keeps its
 * position and takes the first non-null chamber of the group. Pure.
 */
export function collapseDuplicateActions(
  actions: readonly BillActionView[],
): readonly BillActionView[] {
  const keyOf = (action: BillActionView): string => `${action.actedOn}\u0000${action.description}`;
  const firstChamberByKey = new Map<string, BillActionView['chamber']>();
  for (const action of actions) {
    const key = keyOf(action);
    if ((firstChamberByKey.get(key) ?? null) === null) {
      firstChamberByKey.set(key, action.chamber);
    }
  }
  const seen = new Set<string>();
  return actions.flatMap((action) => {
    const key = keyOf(action);
    if (seen.has(key)) {
      return [];
    }
    seen.add(key);
    const chamber = firstChamberByKey.get(key) ?? null;
    return [chamber === action.chamber ? action : { ...action, chamber }];
  });
}

/**
 * text/html first, then application/pdf; other types skipped; at most one of each; only http(s)
 * URLs (the read model already refuses others; this is defence in depth). Pure.
 */
export function selectReaderLinks(
  links: BillVersionView['links'],
): readonly { readonly mediaType: ReaderMediaType; readonly url: string }[] {
  return READER_MEDIA_TYPES.flatMap((mediaType) => {
    const link = links.find(
      (candidate) => candidate.mediaType === mediaType && isReaderUrl(candidate.url),
    );
    return link === undefined ? [] : [{ mediaType, url: link.url }];
  });
}

/** The title cut at a word boundary to at most META_DESCRIPTION_MAX_CHARACTERS, with '…'. Pure. */
export function toMetaDescription(title: string): string {
  const collapsed = title.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= META_DESCRIPTION_MAX_CHARACTERS) {
    return collapsed;
  }
  const room = collapsed.slice(0, META_DESCRIPTION_MAX_CHARACTERS - ELLIPSIS.length + 1);
  const lastSpace = room.lastIndexOf(' ');
  const cut = lastSpace > 0 ? room.slice(0, lastSpace) : room.slice(0, -1);
  return `${cut.replace(/[\s,;:.]+$/, '')}${ELLIPSIS}`;
}

function officialPage(url: string | null): BillPageModel['officialPage'] {
  if (url === null || !isReaderUrl(url)) {
    return null;
  }
  const host = new URL(url).hostname.replace(/^www\./, '');
  return { url, label: officialPageLabel(host) };
}

function federalSponsorPerson(
  sponsor: FederalSponsorView,
  links: PublishedLinkBuilders,
): PersonLinkModel {
  const name = [
    federalMemberTitle(sponsor.isHouseMember, sponsor.stateCode),
    sponsor.firstName,
    sponsor.middleName,
    sponsor.lastName,
  ]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join(' ');
  const detailParts = [partyName(sponsor.partyCode), stateName(sponsor.stateCode)];
  if (sponsor.isHouseMember && sponsor.district !== null && sponsor.district > 0) {
    detailParts.push(`District ${sponsor.district}`);
  }
  return {
    name,
    detail: `(${detailParts.join(', ')})`,
    note: null,
    href: sponsor.legislatorSlug === null ? null : links.legislatorHref(sponsor.legislatorSlug),
  };
}

function sponsorshipPerson(
  sponsorship: BillSponsorshipView,
  links: PublishedLinkBuilders,
): PersonLinkModel {
  const notes = [
    sponsorship.sponsoredOn === null
      ? null
      : joinedNote(toDisplayDate(sponsorship.sponsoredOn).text),
    sponsorship.withdrawnOn === null
      ? null
      : withdrewNote(toDisplayDate(sponsorship.withdrawnOn).text),
  ].filter((note): note is string => note !== null);
  const party = sponsorship.legislator?.party ?? null;
  return {
    name: sponsorship.legislator?.displayName ?? sponsorship.sponsorName,
    detail: party === null ? null : `(${party})`,
    note: notes.length === 0 ? null : notes.join(', '),
    href:
      sponsorship.legislator === null ? null : links.legislatorHref(sponsorship.legislator.slug),
  };
}

/** By family name (or the printed name), then display name, then the printed name. */
function compareSponsorships(left: BillSponsorshipView, right: BillSponsorshipView): number {
  return (
    compareText(
      left.legislator?.familyName ?? left.sponsorName,
      right.legislator?.familyName ?? right.sponsorName,
    ) ||
    compareText(left.legislator?.displayName ?? '', right.legislator?.displayName ?? '') ||
    compareText(left.sponsorName, right.sponsorName)
  );
}

/** Throws WebStoredDataInvalidError when a sponsorship's role is not one this level stores. */
function assertKnownRoles(view: BillPageView): void {
  const allowed =
    view.routeKey.level === 'federal' ? FEDERAL_SPONSORSHIP_ROLES : INDIANA_SPONSORSHIP_ROLES;
  for (const sponsorship of view.sponsorships) {
    if (!allowed.has(sponsorship.role)) {
      throw new WebStoredDataInvalidError(
        { table: 'sponsorships', naturalKey: view.slug, column: 'role' },
        `role ${JSON.stringify(sponsorship.role)} is not one a ${view.routeKey.level} bill page can show (${[...allowed].join(', ')})`,
      );
    }
  }
}

function sponsorsModel(view: BillPageView, links: PublishedLinkBuilders): SponsorsModel {
  assertKnownRoles(view);
  if (view.routeKey.level === 'state') {
    return {
      kind: 'state',
      groups: INDIANA_SPONSOR_ROLE_ORDER.flatMap((role) => {
        const people = view.sponsorships
          .filter((sponsorship) => sponsorship.role === role)
          .toSorted(compareSponsorships)
          .map((sponsorship) => sponsorshipPerson(sponsorship, links));
        return people.length === 0
          ? []
          : [{ role, heading: INDIANA_SPONSOR_ROLE_HEADINGS[role], people }];
      }),
    };
  }
  if (view.detailPending) {
    return { kind: 'federalPending' };
  }
  if (view.federalSponsor === null || view.federalCosponsorCount === null) {
    // M2-05 sets both on every fetched federal bill; their absence is drift in the read model.
    throw new WebStoredDataInvalidError(
      { table: 'bills', naturalKey: view.slug, column: "raw->'sponsors'" },
      'a fetched federal bill reached the page without its sponsor or cosponsor count',
    );
  }
  return {
    kind: 'federal',
    sponsor: federalSponsorPerson(view.federalSponsor, links),
    cosponsorCount: view.federalCosponsorCount,
    cosponsorCountText: cosponsorCountSentence(view.federalCosponsorCount),
    indianaCosponsors: view.sponsorships
      .filter((sponsorship) => sponsorship.role === 'cosponsor')
      .toSorted(compareSponsorships)
      .map((sponsorship) => sponsorshipPerson(sponsorship, links)),
  };
}

function rollCallQuestion(rollCall: BillRollCallView): string {
  const { question, amendmentNumber } = rollCall;
  return amendmentNumber === null || question.includes(amendmentNumber)
    ? question
    : `${question} (${amendmentNumber})`;
}

function rollCallResultText(level: GovernmentLevel, rollCall: BillRollCallView): string {
  if (level === 'federal' || rollCall.passed === null) {
    return rollCall.result;
  }
  return rollCall.passed ? INDIANA_RESULT_TEXT.passed : INDIANA_RESULT_TEXT.failed;
}

function rollCallRow(
  level: GovernmentLevel,
  rollCall: BillRollCallView,
  links: PublishedLinkBuilders,
): RollCallRowModel {
  return {
    date: toDisplayDate(rollCall.votedOn),
    chamberName: CHAMBER_NAMES[rollCall.voteRouteKey.chamber],
    question: rollCallQuestion(rollCall),
    description: rollCall.description,
    href: links.voteHref(rollCall.voteRouteKey),
    resultText: rollCallResultText(level, rollCall),
    tallyText: tallyText(rollCall),
  };
}

function versionItems(
  level: GovernmentLevel,
  versions: readonly BillVersionView[],
): readonly VersionItemModel[] {
  const ordered = orderVersions(level, versions);
  return ordered.map((version, index) => ({
    name: version.name,
    date: version.publishedOn === null ? null : toDisplayDate(version.publishedOn),
    isLatest: index === ordered.length - 1,
    links: selectReaderLinks(version.links).map(({ mediaType, url }) => ({
      url,
      label: versionLinkLabel(version.name, mediaType),
    })),
  }));
}

function actionRows(
  level: GovernmentLevel,
  actions: readonly BillActionView[],
): readonly ActionRowModel[] {
  const newestFirst = orderActionsNewestFirst(level, actions);
  const shown = level === 'federal' ? collapseDuplicateActions(newestFirst) : newestFirst;
  return shown.map((action) => ({
    date: toDisplayDate(action.actedOn),
    chamberName: action.chamber === null ? null : CHAMBER_NAMES[action.chamber],
    description: action.description,
  }));
}

/**
 * The status line is the history's first row, so the two can never disagree: bills.latest_action_*
 * lags Open States' action order on 62 Indiana bills (HB 1001 would read as unsigned while its
 * history shows it became law). The stored latest action stands in only when no action is stored.
 */
function latestActionOf(
  actions: readonly ActionRowModel[],
  storedLatestAction: BillPageView['latestAction'],
): BillPageModel['latestAction'] {
  const [newest] = actions;
  if (newest !== undefined) {
    return { date: newest.date, description: newest.description };
  }
  return storedLatestAction === null
    ? null
    : {
        date: toDisplayDate(storedLatestAction.actedOn),
        description: storedLatestAction.description,
      };
}

/**
 * Pure. Throws WebUnknownBillTypeError, WebUnofficialSummaryError, WebSummaryInvariantError, and
 * WebRouteKeyInvalidError (via billPath).
 */
export function toBillPageModel(view: BillPageView, links: PublishedLinkBuilders): BillPageModel {
  const level = view.routeKey.level;
  const isFederal = level === 'federal';
  const path = billPath(view.routeKey);
  const typeName = billTypeName(level, view.routeKey.billType, view.slug);
  const actions = actionRows(level, view.actions);
  return {
    path,
    documentTitle: documentTitle(view.identifier, isFederal, view.sessionName),
    heading: view.identifier,
    metaDescription: toMetaDescription(view.title),
    contextLine: contextLine(
      typeName,
      sessionPhrase(isFederal, view.sessionName),
      view.introducedOn === null ? null : toDisplayDate(view.introducedOn).text,
    ),
    title: view.title,
    officialTitle:
      view.officialTitle === null || view.officialTitle.trim() === view.title.trim()
        ? null
        : view.officialTitle,
    officialPage: officialPage(view.officialPageUrl),
    latestAction: latestActionOf(actions, view.latestAction),
    summary: selectOfficialSummary(level, view.officialSummaryCandidates, path),
    sponsors: sponsorsModel(view, links),
    rollCalls: view.rollCalls.map((rollCall) => rollCallRow(level, rollCall, links)),
    versions: versionItems(level, view.versions),
    actions,
    isFederal,
  };
}
