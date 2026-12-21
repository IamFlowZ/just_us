/**
 * Pure renderers for `just lookup`: the report on stdout (text or one JSON document), one stderr
 * paragraph per miss, and roster warnings. The confirmation line and the `--json` field are the
 * only places outside the geocoder URLs where an address is revealed: it goes to the person who
 * typed it, on stdout, and nowhere else. Both name the benchmark whose address list matched, so a
 * resident can judge the match.
 */
import { assertNever } from '@just-us/shared';
import type { InvalidAddressInput } from '../address-input.js';
import type { GeocoderBenchmark } from '../census/geocoder-constants.js';
import { DISTRICT_SEAT_DESCRIPTIONS, type DistrictSeat } from '../districts/district-seats.js';
import type {
  BenchmarksTried,
  CensusMapVintage,
  ResolutionMiss,
} from '../districts/resolve-districts.js';
import { formatOrdinal } from '../format-ordinal.js';
import {
  type CurrentLegislator,
  type DistrictRepresentation,
  isRosterComplete,
  type LegislatorLookup,
  listRepresentations,
} from '../lookup/assemble-legislator-lookup.js';
import type { AddressLookup } from '../lookup/lookup-legislators.js';
import { describeNoMatchGuidance } from '../lookup/no-match-guidance.js';
import {
  MAX_RECENT_ACTIVITY_LIMIT,
  type RecentSponsorship,
  type RecentVotePosition,
} from '../lookup/recent-activity.js';
import { LOOKUP_USAGE, type LookupArgumentsProblem } from './lookup-arguments.js';

export {
  NO_MATCH_EXAMPLE_ADDRESS,
  NO_MATCH_EXAMPLE_INTERSECTION,
  NO_MATCH_GUIDANCE_EXAMPLES,
} from '../lookup/no-match-guidance.js';

/** One legislator's recent sponsorships and votes. */
export interface LegislatorActivity {
  readonly sponsorships: ReadonlyArray<RecentSponsorship>;
  readonly votePositions: ReadonlyArray<RecentVotePosition>;
}

/** Everything the report shows. */
export interface LookupReport {
  readonly lookup: AddressLookup;
  /** Empty with --limit 0: then no activity section (text) or key (JSON) is rendered at all. */
  readonly activityByLegislatorId: ReadonlyMap<string, LegislatorActivity>;
}

/** How the report names each seat's chamber. */
const SEAT_CHAMBER_LABELS = {
  congressional: 'U.S. House',
  usSenate: 'U.S. Senate',
  stateSenate: 'Indiana Senate',
  stateHouse: 'Indiana House',
} as const satisfies Readonly<Record<DistrictSeat, string>>;

/** Which ingest command loads each seat's terms (for roster warnings). */
const SEAT_INGEST_COMMANDS = {
  congressional: 'just ingest federal',
  usSenate: 'just ingest federal',
  stateSenate: 'just ingest indiana',
  stateHouse: 'just ingest indiana',
} as const satisfies Readonly<Record<DistrictSeat, string>>;

const VOTE_OPTION_LABELS = {
  yes: 'Yes',
  no: 'No',
  present: 'Present',
  not_voting: 'Not voting',
  excused: 'Excused',
  other: 'Other',
} as const;

/** The confirmation line's name for each benchmark, e.g. "Census matched (2020 Census address list): …". */
const BENCHMARK_LABELS = {
  current: 'current address list',
  census2020: '2020 Census address list',
} as const satisfies Readonly<Record<GeocoderBenchmark, string>>;

/** Lines under the confirmation line explaining a match outside the current address list. */
const BENCHMARK_CONFIRMATION_NOTES = {
  current: [],
  census2020: [
    'The current Census address list has no match for this address. Its location comes from the',
    '2020 list; its districts come from the current maps.',
  ],
} as const satisfies Readonly<Record<GeocoderBenchmark, ReadonlyArray<string>>>;

/** The line a miss paragraph gains when the place came from outside the current address list. */
const BENCHMARK_MISS_NOTES = {
  current: '',
  census2020:
    'Matched only in the 2020 Census address list; the current list has no match for it.\n',
} as const satisfies Readonly<Record<GeocoderBenchmark, string>>;

const CODE_COLUMN_PADDING = 2;
const ACTIVITY_LABEL_WIDTH = 'Sponsored'.length + 2;
const DATE_WIDTH = 'YYYY-MM-DD'.length;
const UNDATED = 'undated';
const NONE_ON_RECORD = 'none on record';
const INDENT = '  ';

function describeMapVintage(vintage: CensusMapVintage): string {
  const legislative =
    vintage.stateSenateMapYear === vintage.stateHouseMapYear
      ? `${vintage.stateSenateMapYear} state legislative`
      : `${vintage.stateSenateMapYear} state senate, ${vintage.stateHouseMapYear} state house`;
  return `${formatOrdinal(vintage.congressNumber)} Congress, ${legislative}`;
}

function legislatorHeading(
  legislator: CurrentLegislator,
  representation: DistrictRepresentation,
): string {
  const party = legislator.party === null ? '' : ` (${legislator.party})`;
  return `${INDENT}${legislator.displayName}${party} · ${SEAT_CHAMBER_LABELS[representation.seat]} · ${representation.district.code}`;
}

function activityLines(label: string, entries: ReadonlyArray<string>): ReadonlyArray<string> {
  const prefix = `${INDENT}${INDENT}`;
  if (entries.length === 0) {
    return [`${prefix}${label.padEnd(ACTIVITY_LABEL_WIDTH)}${NONE_ON_RECORD}`];
  }
  return entries.map(
    (entry, index) => `${prefix}${(index === 0 ? label : '').padEnd(ACTIVITY_LABEL_WIDTH)}${entry}`,
  );
}

function sponsorshipText(sponsorship: RecentSponsorship): string {
  const date = (sponsorship.activityOn ?? UNDATED).padEnd(DATE_WIDTH);
  return `${date}  ${sponsorship.billIdentifier}  ${sponsorship.billTitle}  (${sponsorship.role})`;
}

function voteText(vote: RecentVotePosition): string {
  const bill =
    vote.billIdentifier === null
      ? ''
      : ` · ${vote.billIdentifier} ${vote.billTitle ?? ''}`.trimEnd();
  return `${vote.votedOn}  ${VOTE_OPTION_LABELS[vote.option]}  ${vote.question}${bill} · ${vote.result}`;
}

function representationLines(
  representation: DistrictRepresentation,
  activityByLegislatorId: ReadonlyMap<string, LegislatorActivity>,
): ReadonlyArray<string> {
  if (representation.legislators.length === 0) {
    return [
      `${INDENT}${NONE_ON_RECORD} · ${SEAT_CHAMBER_LABELS[representation.seat]} · ${representation.district.code}`,
    ];
  }
  return representation.legislators.flatMap((legislator) => {
    const activity = activityByLegislatorId.get(legislator.legislatorId);
    return [
      legislatorHeading(legislator, representation),
      ...(activity === undefined
        ? []
        : [
            ...activityLines('Sponsored', activity.sponsorships.map(sponsorshipText)),
            ...activityLines('Voted', activity.votePositions.map(voteText)),
          ]),
    ];
  });
}

/** Human text for stdout. Reveals the matched address once, in the confirmation line. */
export function renderLookupReportText(report: LookupReport): string {
  const { resolution, legislators } = report.lookup;
  const representations = listRepresentations(legislators);
  const codeWidth =
    Math.max(...representations.map(({ district }) => district.code.length)) + CODE_COLUMN_PADDING;
  const lines = [
    `Census matched (${BENCHMARK_LABELS[resolution.benchmark]}): ${resolution.matchedAddress.reveal()}`,
    ...BENCHMARK_CONFIRMATION_NOTES[resolution.benchmark].map((note) => `${INDENT}${note}`),
    `${INDENT}Not your address? Re-run with the street, city, and ZIP code.`,
    '',
    `Districts (map cycle ${legislators.cycle}; Census layers: ${describeMapVintage(resolution.districts.mapVintage)})`,
    ...representations.map(
      ({ district }) => `${INDENT}${district.code.padEnd(codeWidth)}${district.name}`,
    ),
    '',
    `Legislators on ${legislators.asOfDate}`,
    ...representations.flatMap((representation) =>
      representationLines(representation, report.activityByLegislatorId),
    ),
  ];
  return `${lines.join('\n')}\n`;
}

function legislatorJson(
  legislator: CurrentLegislator,
  activity: LegislatorActivity | undefined,
): Readonly<Record<string, unknown>> {
  return {
    slug: legislator.slug,
    name: legislator.displayName,
    party: legislator.party,
    level: legislator.level,
    chamber: legislator.chamber,
    termStartOn: legislator.termStartOn,
    termEndOn: legislator.termEndOn,
    ...(activity === undefined
      ? {}
      : { recentSponsorships: activity.sponsorships, recentVotes: activity.votePositions }),
  };
}

/**
 * One JSON document for stdout. The only other place the matched address is revealed; `benchmark`
 * (one of GEOCODER_BENCHMARKS) follows it.
 */
export function renderLookupReportJson(report: LookupReport): string {
  const { resolution, legislators } = report.lookup;
  const document = {
    outcome: 'resolved',
    matchedAddress: resolution.matchedAddress.reveal(),
    benchmark: resolution.benchmark,
    asOfDate: legislators.asOfDate,
    cycle: legislators.cycle,
    mapVintage: resolution.districts.mapVintage,
    rosterComplete: isRosterComplete(legislators),
    districts: listRepresentations(legislators).map((representation) => ({
      seat: representation.seat,
      code: representation.district.code,
      name: representation.district.name,
      censusGeoid: representation.district.censusGeoid,
      seatCount: representation.seatCount,
      legislators: representation.legislators.map((legislator) =>
        legislatorJson(legislator, report.activityByLegislatorId.get(legislator.legislatorId)),
      ),
    })),
  };
  return `${JSON.stringify(document)}\n`;
}

/**
 * Where the CLI breaks step 2 of the guidance across lines: after each of these phrases (the space
 * that follows becomes a newline and the continuation indent). The wording itself comes from
 * describeNoMatchGuidance, shared with the web lookup page; only the layout is the CLI's.
 */
const NO_MATCH_STEP_LINE_BREAKS = [
  'the nearest intersection,',
  'Check the districts it shows:',
] as const;

/** Indent of a numbered step's first line, and of its continuation lines. */
const STEP_INDENT = '  ';
const STEP_CONTINUATION_INDENT = '     ';

/** `text` split after each phrase in `breakAfter` (in order); throws if a phrase is missing. */
function wrapAfterPhrases(text: string, breakAfter: ReadonlyArray<string>): ReadonlyArray<string> {
  const lines: string[] = [];
  let remaining = text;
  for (const phrase of breakAfter) {
    const marker = `${phrase} `;
    const index = remaining.indexOf(marker);
    if (index === -1) {
      throw new Error(`The no-match guidance no longer contains the line break phrase "${phrase}"`);
    }
    lines.push(remaining.slice(0, index + phrase.length));
    remaining = remaining.slice(index + marker.length);
  }
  return [...lines, remaining];
}

/**
 * The no-match guidance as the CLI prints it (gate-1 decision, 2026-10-03): which address lists
 * were searched, then the two numbered steps, then the PO box line.
 */
function noMatchText(benchmarksTried: BenchmarksTried): string {
  const guidance = describeNoMatchGuidance(benchmarksTried);
  const [firstStep, secondStep] = guidance.steps;
  const [secondStepFirstLine, ...secondStepContinuation] = wrapAfterPhrases(
    secondStep,
    NO_MATCH_STEP_LINE_BREAKS,
  );
  return [
    guidance.searched,
    guidance.lead,
    `${STEP_INDENT}1. ${firstStep}`,
    `${STEP_INDENT}2. ${secondStepFirstLine}`,
    ...secondStepContinuation.map((line) => `${STEP_CONTINUATION_INDENT}${line}`),
    guidance.closing,
    '',
  ].join('\n');
}

/**
 * One stderr paragraph per miss kind; never mentions the address. A miss whose place came from the
 * 2020 address list says so in one extra line.
 */
export function renderMissText(miss: ResolutionMiss | InvalidAddressInput): string {
  switch (miss.kind) {
    case 'no-match':
      return noMatchText(miss.benchmarksTried);
    case 'ambiguous':
      return `The Census Geocoder matched ${miss.matchCount} places for that address.\nAdd the city and ZIP code so it names exactly one place.\n${BENCHMARK_MISS_NOTES[miss.benchmark]}`;
    case 'outside-indiana':
      return `That address is outside Indiana (Census state code ${miss.stateFips}). just_us covers Indiana only.\n${BENCHMARK_MISS_NOTES[miss.benchmark]}`;
    case 'layer-missing': {
      const received =
        miss.presentLayerKeys.length === 0 ? '(none)' : miss.presentLayerKeys.join(', ');
      return `The Census did not return a ${DISTRICT_SEAT_DESCRIPTIONS[miss.seat]} for that address, so its legislators cannot be looked up.\nLayers received: ${received}. If this happens for known Indiana addresses, the Census changed its district layers (docs/research/census-geocoder-and-indiana-context.md §A5).\n${BENCHMARK_MISS_NOTES[miss.benchmark]}`;
    }
    case 'placeholder-district':
      return `The Census places that address in no ${DISTRICT_SEAT_DESCRIPTIONS[miss.seat]} (GEOID ${miss.censusGeoid}), as happens for points on water or at a map edge.\nCheck the address.\n${BENCHMARK_MISS_NOTES[miss.benchmark]}`;
    case 'invalid-address':
      return miss.reason === 'empty'
        ? 'The address is empty. Enter a street address, city, and ZIP code.\n'
        : `The address is longer than ${miss.maxLength} characters, the most the Census Geocoder accepts.\n`;
    default:
      return assertNever(miss, 'Unhandled lookup miss');
  }
}

/** `{"outcome":"<kind>", ...miss fields}` for stdout under --json. */
export function renderMissJson(miss: ResolutionMiss | InvalidAddressInput): string {
  const { kind, ...fields } = miss;
  return `${JSON.stringify({ outcome: kind, ...fields })}\n`;
}

/** stderr text for a command line that could not be parsed: the reason, then LOOKUP_USAGE. */
export function renderArgumentsProblemText(
  problem: Exclude<LookupArgumentsProblem, { readonly kind: 'help' }>,
): string {
  if (problem.kind === 'invalid-address') {
    return `${renderMissText(problem)}${LOOKUP_USAGE}\n`;
  }
  const reasons = {
    'missing-address': 'No address given.',
    'unknown-option':
      'Unknown option. Put -- before the address if a word of it starts with a dash.',
    'invalid-limit': `--limit takes a whole number from 0 to ${MAX_RECENT_ACTIVITY_LIMIT}.`,
  } as const;
  return `${reasons[problem.reason]}\n${LOOKUP_USAGE}\n`;
}

/**
 * One stderr line per district whose count ≠ seatCount, e.g.
 * "IN-HD-97: expected 1 current legislator, found 0; has `just ingest indiana` run?"
 */
export function renderRosterWarnings(lookup: LegislatorLookup): ReadonlyArray<string> {
  return listRepresentations(lookup).flatMap((representation) => {
    const found = representation.legislators.length;
    const expected = representation.seatCount;
    if (found === expected) {
      return [];
    }
    const noun = expected === 1 ? 'legislator' : 'legislators';
    const hint =
      found < expected
        ? `has \`${SEAT_INGEST_COMMANDS[representation.seat]}\` run?`
        : 'overlapping terms; check terms.end_on';
    return [
      `${representation.district.code}: expected ${expected} current ${noun}, found ${found}; ${hint}`,
    ];
  });
}
