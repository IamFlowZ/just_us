/**
 * The positions table (M2-08 §5.5): one row per live position, who it is (a linked legislator or the
 * printed name), how they voted, party and district; the server-side order (Q1: grouped by vote,
 * then by last name); and the caption that names and summarises the table.
 */
import type { VoteOption } from '@just-us/db';
import type { PublishedLinkBuilders } from '../published-link-builders.js';
import type { VotePageView, VotePositionView } from '../read-models/vote-page-view.js';
import type { LinkView } from './link-view.js';
import { describeVote } from './vote-key.js';
import { labelVoteOption, SHORT_CHAMBER_NAMES, VOTE_OPTION_ORDER } from './vote-labels.js';
import { tallyPositionOptions } from './vote-totals.js';

/** Whose positions the table lists: Indiana's whole chamber, or Indiana's members of Congress only (F2). */
export const POSITION_SCOPES = {
  wholeChamber: 'whole-chamber',
  indianaDelegation: 'indiana-delegation',
} as const;
export type PositionScope = (typeof POSITION_SCOPES)[keyof typeof POSITION_SCOPES];

export const POSITION_COLUMNS = ['Name', 'Vote', 'Party', 'District'] as const;
export type PositionColumn = (typeof POSITION_COLUMNS)[number];

/**
 * Header text shown instead at narrow widths (320 px, i.e. 400 % zoom) so four columns fit; the full
 * label stays in the header for screen readers (visually hidden, never removed).
 */
export const POSITION_COLUMN_SHORT_LABELS = {
  District: 'Dist.',
} as const satisfies Partial<Record<PositionColumn, string>>;

export interface PositionRowView {
  /** voter_key: stable and unique per vote. */
  readonly key: string;
  readonly name:
    | { readonly kind: 'linked'; readonly link: LinkView }
    | { readonly kind: 'printed'; readonly text: string };
  /** 'Yes' | 'No' | 'Present' | 'Excused' | 'Did not vote' | the raw option for `other` */
  readonly voteText: string;
  /** 'Republican' | 'Not on record' */
  readonly partyText: string;
  /** '100' | 'Not on record'; null when the District column is absent (U.S. Senate). */
  readonly districtText: string | null;
}

export interface VotePositionsView {
  readonly scope: PositionScope;
  /** The h2. */
  readonly sectionHeading: string;
  /** Federal only: the positions are Indiana's members, the totals the whole chamber. */
  readonly scopeNote: string | null;
  /** The table's visible name and summary line. */
  readonly caption: string;
  readonly columns: readonly PositionColumn[];
  /** Narrow-width header text per column, where one exists (POSITION_COLUMN_SHORT_LABELS). */
  readonly columnShortLabels: Readonly<Partial<Record<PositionColumn, string>>>;
  /** Already ordered. */
  readonly rows: readonly PositionRowView[];
  /** Set (and rows empty) when the vote has no live positions: no table is rendered. */
  readonly emptyText: string | null;
  /** Set only when some row is a printed name. */
  readonly printedNameNote: string | null;
}

export const POSITIONS_COPY = {
  federalHeading: "How Indiana's members voted",
  stateHeading: 'How each member voted',
  notOnRecord: 'Not on record',
  empty: "We have no record of how Indiana's members voted on this roll call.",
  printedNameNote:
    'Names without a link are printed as they appear in the official record. We could not match them to a legislator on this date.',
} as const;

const PLURAL_RULES = new Intl.PluralRules('en-US');
/** Names compare by letters, ignoring case and accents ('André' with 'Andre'); ties fall to voter_key. */
const NAME_COLLATOR = new Intl.Collator('en-US', { sensitivity: 'base' });

function pluralise(count: number, singular: string, plural: string): string {
  return `${count} ${PLURAL_RULES.select(count) === 'one' ? singular : plural}`;
}

function firstNonBlank(...values: readonly (string | null)[]): string | null {
  return values.find((value): value is string => value !== null && value.trim() !== '') ?? null;
}

/** A row shows the printed name when the voter is unresolved or resolved to a member of the other chamber (F6). */
function isPrintedName(position: VotePositionView): boolean {
  return position.legislator === null || position.seatedInOtherChamberAtVote;
}

function toRow(
  position: VotePositionView,
  hasDistrictColumn: boolean,
  links: PublishedLinkBuilders,
  voteDescription: string,
): PositionRowView {
  const voteKey = `${voteDescription} ${position.voterKey}`;
  const { legislator } = position;
  const printed = legislator === null || isPrintedName(position);
  // A printed name is not the person we hold, so only the party printed with the position is theirs.
  const party = printed
    ? firstNonBlank(position.positionParty)
    : firstNonBlank(
        position.positionParty,
        position.seatAtVote?.termParty ?? null,
        legislator.party,
      );
  const districtNumber = position.seatAtVote?.districtNumber ?? null;
  return {
    key: position.voterKey,
    name: printed
      ? { kind: 'printed', text: position.voterName }
      : {
          kind: 'linked',
          link: { href: links.legislatorHref(legislator.slug), text: legislator.displayName },
        },
    voteText: labelVoteOption(position.option, position.rawOption, voteKey),
    partyText: party ?? POSITIONS_COPY.notOnRecord,
    districtText: hasDistrictColumn
      ? districtNumber === null
        ? POSITIONS_COPY.notOnRecord
        : String(districtNumber)
      : null,
  };
}

function groupRank(option: VoteOption): number {
  return VOTE_OPTION_ORDER.indexOf(option);
}

/** Family name, given name, display name; a printed name sorts by its printed text in all three. */
function nameKeys(position: VotePositionView): readonly [string, string, string] {
  const { legislator } = position;
  if (legislator === null || isPrintedName(position)) {
    return [position.voterName, position.voterName, position.voterName];
  }
  return [
    legislator.familyName ?? legislator.displayName,
    legislator.givenName ?? legislator.displayName,
    legislator.displayName,
  ];
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Yes, No, Present, Excused, Did not vote, then `other` options by raw text; within a group by family
 * name, given name, display name, and finally voter_key, so equal names never reorder between builds.
 * Pure; returns a new array.
 */
export function orderPositions(
  positions: readonly VotePositionView[],
): readonly VotePositionView[] {
  return positions.toSorted((left, right) => {
    const byGroup = groupRank(left.option) - groupRank(right.option);
    if (byGroup !== 0) {
      return byGroup;
    }
    if (left.option === 'other') {
      const byRawOption =
        NAME_COLLATOR.compare(left.rawOption, right.rawOption) ||
        compareCodeUnits(left.rawOption, right.rawOption);
      if (byRawOption !== 0) {
        return byRawOption;
      }
    }
    const leftKeys = nameKeys(left);
    const rightKeys = nameKeys(right);
    for (const index of [0, 1, 2] as const) {
      const byName = NAME_COLLATOR.compare(leftKeys[index], rightKeys[index]);
      if (byName !== 0) {
        return byName;
      }
    }
    return compareCodeUnits(left.voterKey, right.voterKey);
  });
}

/** "Indiana's 9 U.S. House members" | "Indiana's 2 U.S. senators" | '100 members of the Indiana House' */
function captionSubject(view: VotePageView): string {
  const count = view.positions.length;
  const { level, chamber } = view.routeKey;
  if (level === 'federal') {
    return chamber === 'house'
      ? `Indiana's ${pluralise(count, 'U.S. House member', 'U.S. House members')}`
      : `Indiana's ${pluralise(count, 'U.S. senator', 'U.S. senators')}`;
  }
  return `${pluralise(count, 'member', 'members')} of the ${SHORT_CHAMBER_NAMES.state[chamber]}`;
}

/** '6 yes, 3 no' | '2 voted for Jeffries, 7 voted for Johnson (LA)': non-zero groups in row order. */
function captionTallies(view: VotePageView, orderedRows: readonly VotePositionView[]): string {
  const tally = tallyPositionOptions(view);
  const standardGroups = VOTE_OPTION_ORDER.filter(
    (option): option is Exclude<VoteOption, 'other'> => option !== 'other' && tally[option] > 0,
  ).map(
    (option) => `${tally[option]} ${labelVoteOption(option, '', describeVote(view)).toLowerCase()}`,
  );
  const otherCounts = new Map<string, number>();
  for (const position of orderedRows) {
    if (position.option === 'other') {
      otherCounts.set(position.rawOption, (otherCounts.get(position.rawOption) ?? 0) + 1);
    }
  }
  const otherGroups = [...otherCounts].map(
    ([rawOption, count]) => `${count} voted for ${rawOption}`,
  );
  return [...standardGroups, ...otherGroups].join(', ');
}

/** The positions section's view. Pure. */
export function buildVotePositions(
  view: VotePageView,
  links: PublishedLinkBuilders,
): VotePositionsView {
  const federal = view.routeKey.level === 'federal';
  // Both U.S. senators represent the whole state, so the Senate table has no District column.
  const hasDistrictColumn = !(federal && view.routeKey.chamber === 'senate');
  const ordered = orderPositions(view.positions);
  const rows = ordered.map((position) =>
    toRow(position, hasDistrictColumn, links, describeVote(view)),
  );
  const chamberName = SHORT_CHAMBER_NAMES[view.routeKey.level][view.routeKey.chamber];
  const tallies = captionTallies(view, ordered);
  const hasTotals =
    view.counts.yes + view.counts.no + view.counts.present + view.counts.notVoting > 0;
  return {
    scope: federal ? POSITION_SCOPES.indianaDelegation : POSITION_SCOPES.wholeChamber,
    sectionHeading: federal ? POSITIONS_COPY.federalHeading : POSITIONS_COPY.stateHeading,
    scopeNote: federal
      ? hasTotals
        ? `We list only Indiana's members. The totals above count the whole ${chamberName}.`
        : "We list only Indiana's members."
      : null,
    caption: tallies === '' ? captionSubject(view) : `${captionSubject(view)}: ${tallies}`,
    columns: hasDistrictColumn ? POSITION_COLUMNS : POSITION_COLUMNS.slice(0, 3),
    columnShortLabels: POSITION_COLUMN_SHORT_LABELS,
    rows,
    emptyText: rows.length === 0 ? POSITIONS_COPY.empty : null,
    printedNameNote: rows.some((row) => row.name.kind === 'printed')
      ? POSITIONS_COPY.printedNameNote
      : null,
  };
}
