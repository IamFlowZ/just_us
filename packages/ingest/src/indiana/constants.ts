/**
 * Fixed facts about Open States v3 and the Indiana General Assembly that the Indiana ingest relies
 * on (design §3.1, §7.3). Nothing here is configurable at runtime.
 */
import type { Chamber, VoteOption } from '@just-us/db';
import { KNOWN_HOSTS } from '@just-us/shared';

/** Open States' id for the Indiana jurisdiction. */
export const INDIANA_JURISDICTION_ID = 'ocd-jurisdiction/country:us/state:in/government' as const;
/** Origin of the Open States v3 API (rate-limited and budgeted per key). */
export const OPENSTATES_API_ORIGIN = `https://${KNOWN_HOSTS.openStates}` as const;
/** Origin of the public-read bulk session archives. */
export const OPENSTATES_BULK_ORIGIN = `https://${KNOWN_HOSTS.openStatesData}` as const;

/** Server-enforced caps (api/bills.py max_per_page 20, api/people.py 50). Out of range is a 400. */
export const OPENSTATES_PAGE_SIZE = { bills: 20, people: 50 } as const;
/** `identifier=` is repeatable up to 20 per request. */
export const OPENSTATES_MAX_IDENTIFIERS_PER_REQUEST = 20;
/** `id=` batches follow the people page size. */
export const OPENSTATES_MAX_PERSON_IDS_PER_REQUEST = OPENSTATES_PAGE_SIZE.people;

/**
 * Sent as repeated `include=` parameters (a comma list fails enum validation with a 422). `votes`
 * is mandatory: its presence makes the bill's vote set authoritative.
 */
export const OPENSTATES_BILL_INCLUDES = [
  'sponsorships',
  'abstracts',
  'other_titles',
  'other_identifiers',
  'actions',
  'sources',
  'documents',
  'versions',
  'votes',
] as const;
/** `offices` and `sources` are not requested: no column uses them. */
export const OPENSTATES_PERSON_INCLUDES = ['other_names', 'other_identifiers', 'links'] as const;
/** Also eager-loads each session's `downloads[]` (the bulk archive URLs). */
export const OPENSTATES_JURISDICTION_INCLUDES = ['legislative_sessions'] as const;
/** `updated_desc` rather than `updated_asc`: see design §4.4 (paging drift). */
export const OPENSTATES_BILL_SORT = 'updated_desc' as const;

/**
 * Open States counts requests per key in fixed minutes of its own clock (research §1). When a
 * request's retries end on 429, the client waits this long and sends it once more: a full minute
 * after the refused attempt, plus a second for its transit, lands in a later server minute whatever
 * the clock skew (M1-13 U1).
 */
export const OPENSTATES_MINUTE_WINDOW_WAIT_MS = 61_000;

/** CLAUDE.md: the default `--since` is the last successful watermark minus one day. */
export const INCREMENTAL_OVERLAP_MS = 86_400_000;
/** Legislative dates and "today" are Indiana-local. */
export const INDIANA_TIME_ZONE = 'America/Indiana/Indianapolis' as const;
/** 100 House seats plus 50 Senate seats. */
export const INDIANA_LEGISLATURE_SEATS = 150;
/** Fewer current legislators than this means an upstream problem: nobody is deactivated. */
export const MINIMUM_CURRENT_ROSTER_SIZE = 135;

/** `ingest_runs.scope` values of the Indiana steps. */
export const INDIANA_INGEST_SCOPES = {
  sessions: 'indiana:sessions',
  people: 'indiana:people',
  /** M2-17 backfill; in the `indiana:` family, so the run lock's stale sweep covers it. */
  termHistory: 'indiana:term-history',
} as const;

/** `ingest_runs.scope` of one session's bills step, e.g. `indiana:bills:2026`. */
export function indianaBillsScope(sessionIdentifier: string): `indiana:bills:${string}` {
  return `indiana:bills:${sessionIdentifier}`;
}

/** `organization.classification` of a chamber → our chamber. */
export const OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION = {
  lower: 'house',
  upper: 'senate',
} as const satisfies Readonly<Record<string, Chamber>>;

/** Open States session classification → `legislative_sessions.classification`. */
export const SESSION_CLASSIFICATION_BY_OPENSTATES = {
  primary: 'regular',
  special: 'special',
  '': 'regular',
} as const;

/** Indiana bill types, as stored in `bills.bill_type`. */
export const INDIANA_BILL_TYPES = ['hb', 'sb', 'hjr', 'sjr', 'hcr', 'scr', 'hr', 'sr'] as const;
/** One of {@link INDIANA_BILL_TYPES}. */
export type IndianaBillType = (typeof INDIANA_BILL_TYPES)[number];

/** Indiana: authors/coauthors sit in the chamber of origin, sponsors/cosponsors in the second chamber. */
export const SPONSORSHIP_ROLES = {
  author: { chamberOfOrigin: true },
  coauthor: { chamberOfOrigin: true },
  sponsor: { chamberOfOrigin: false },
  cosponsor: { chamberOfOrigin: false },
} as const;
/** One of the keys of {@link SPONSORSHIP_ROLES}. */
export type SponsorshipRole = keyof typeof SPONSORSHIP_ROLES;

/** Open States option vocabulary → `vote_option`. Indiana produces only yes / no / excused / not voting. */
export const OPENSTATES_VOTE_OPTION_MAP = {
  yes: 'yes',
  no: 'no',
  'not voting': 'not_voting',
  excused: 'excused',
  absent: 'not_voting',
  abstain: 'present',
  paired: 'other',
  other: 'other',
} as const satisfies Readonly<Record<string, VoteOption>>;

/** Open States `result` → `votes.passed`. */
export const OPENSTATES_VOTE_RESULT_PASSED = { pass: true, fail: false } as const;

/**
 * Normalised voter names that denote the presiding officer rather than a person (design §3.9).
 * House roll calls print the Speaker as "Mr. Speaker". The Senate list is empty on purpose: the
 * Senate is presided over by the Lieutenant Governor, who is not a senator ("Presiding: President"
 * on the roll-call PDF), and every senator who votes, the President Pro Tempore included, is
 * printed by name (docs/research/open-states-indiana.md).
 */
export const PRESIDING_OFFICER_NAME_KEYS = {
  house: ['mr speaker', 'madam speaker'],
  senate: [],
} as const satisfies Readonly<Record<Chamber, readonly string[]>>;

/**
 * The warn line of positions whose upstream person id the chamber rule overrode (M2-14): re-attributed
 * to the printed name's seated member, or left unresolved. Written once per (printed name, from, to)
 * group per run, with a count and one example vote key (M2-17).
 */
export const VOTER_CHAMBER_CORRECTED_LOG_MESSAGE =
  'Indiana voter re-attributed: the upstream person was not seated in the vote chamber that day';

/** sysexits: EX_TEMPFAIL (75) means "stopped cleanly on quota; run again after the reset". */
export const EXIT_CODES = { success: 0, failure: 1, retryLater: 75 } as const;
/** One of the values of {@link EXIT_CODES}. */
export type IndianaExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];
