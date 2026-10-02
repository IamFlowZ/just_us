import { type SourceDataEntity, SourceDataError } from '../../common/errors.js';

/** The senate.gov and congress-legislators documents the Senate step validates. */
export type SenateDataEntity = Extract<
  SourceDataEntity,
  'senate-vote' | 'senate-vote-menu' | 'cvc-member-data' | 'current-legislators'
>;

/**
 * What a parsed senate.gov document can violate, or what a fetched menu would do to the stored
 * votes if trusted. Each is an "impossible state" per the research, so the unit fails loudly
 * (SourceDataError with `invariant`).
 */
export const SENATE_XML_INVARIANTS = [
  /** Detail congress/session/vote_number ≠ the URL we requested. */
  'vote-identity-mismatch',
  /** Menu congress/session ≠ requested. */
  'session-identity-mismatch',
  /** <congress_year> ≠ sessionYear(congress, session). */
  'congress-year-mismatch',
  /** vote_date / modify_date failed parseSenateTimestamp (context: field, reason, value). */
  'invalid-timestamp',
  /** assignMenuVoteDates Err. */
  'invalid-menu-date',
  /** The same number twice in one menu. */
  'duplicate-vote-number',
  /** A menu vote with neither top-level question/result nor en_bloc (data-available entries only). */
  'menu-entry-shape',
  /** The same lis_member_id twice in one roll call. */
  'duplicate-member',
  /** toVoteOption(vote_cast) === 'other' (context: value, lis id). */
  'unknown-vote-cast',
  /** #yes/#no/#present/#not_voting over all members ≠ count yeas/nays/present/absent. */
  'tally-mismatch',
  /** Bill-type document or amendment target whose number is not a positive integer. */
  'invalid-bill-number',
  /**
   * A fetched menu that would lose stored votes: empty, older than a menu already seen, or a full
   * pass would mark more than the allowed number removed (context: reason, see menu-loss-guard).
   */
  'menu-lost-votes',
  /**
   * The menu is not found (senate.gov redirects) although the scope has stored live votes: an
   * outage or a moved file, never a session without votes (context: reason, location).
   */
  'menu-unavailable',
] as const;
/** One of {@link SENATE_XML_INVARIANTS}. */
export type SenateXmlInvariant = (typeof SENATE_XML_INVARIANTS)[number];

/**
 * Builds the SourceDataError for a violated senate.gov invariant (`detail` is the error's `problem`):
 * 'senate.gov senate-vote 119-2-00244: tally-mismatch: …'.
 */
export function senateInvariantError(input: {
  readonly entity: SenateDataEntity;
  readonly key: string;
  readonly invariant: SenateXmlInvariant;
  readonly detail: string;
  readonly context?: Readonly<Record<string, unknown>>;
}): SourceDataError {
  return new SourceDataError({
    source: 'senate.gov',
    entity: input.entity,
    key: input.key,
    invariant: input.invariant,
    problem: input.detail,
    context: input.context,
  });
}
