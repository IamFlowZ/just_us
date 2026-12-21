/**
 * `ingest_runs.scope` strings → what they name. Built from the scope builders' formats
 * (`membersScope`, `billsScope`, `houseVotesScope`, `senateVotesScope`, `CROSSWALK_SCOPE`,
 * `INDIANA_INGEST_SCOPES`, `indianaBillsScope`), so a format change breaks its tests. Pure.
 */
import { type CongressSession, isCongressSession } from '../federal/calendar.js';

/** A scope, parsed. */
export type IngestScopeRef =
  | { readonly kind: 'federal-members'; readonly congress: number }
  | { readonly kind: 'federal-bills'; readonly congress: number }
  | { readonly kind: 'house-votes'; readonly congress: number; readonly session: CongressSession }
  | { readonly kind: 'senate-votes'; readonly congress: number; readonly session: CongressSession }
  | { readonly kind: 'federal-identifiers' }
  | { readonly kind: 'indiana-sessions' }
  | { readonly kind: 'indiana-people' }
  /** M2-17: the manual term-history backfill from the openstates/people YAML. */
  | { readonly kind: 'indiana-term-history' }
  | { readonly kind: 'indiana-bills'; readonly session: string }
  | { readonly kind: 'unknown'; readonly scope: string };

const CONGRESS_SCOPE = /^federal:(members|bills):([1-9]\d*)$/;
const VOTES_SCOPE = /^(federal|senate):votes:([1-9]\d*)-([1-9]\d*)$/;
const INDIANA_BILLS_SCOPE = /^indiana:bills:(.+)$/;

function sessionVotes(
  family: string,
  congress: number,
  session: number,
  scope: string,
): IngestScopeRef {
  if (!isCongressSession(session)) {
    return { kind: 'unknown', scope };
  }
  return family === 'senate'
    ? { kind: 'senate-votes', congress, session }
    : { kind: 'house-votes', congress, session };
}

/** Parses a scope; anything unrecognised is `{ kind: 'unknown', scope }`. */
export function parseIngestScope(scope: string): IngestScopeRef {
  switch (scope) {
    case 'federal:identifiers':
      return { kind: 'federal-identifiers' };
    case 'indiana:sessions':
      return { kind: 'indiana-sessions' };
    case 'indiana:people':
      return { kind: 'indiana-people' };
    case 'indiana:term-history':
      return { kind: 'indiana-term-history' };
    default:
      break;
  }
  const congressScope = CONGRESS_SCOPE.exec(scope);
  if (congressScope !== null) {
    const [, entity, congressText = ''] = congressScope;
    const congress = Number(congressText);
    return entity === 'members'
      ? { kind: 'federal-members', congress }
      : { kind: 'federal-bills', congress };
  }
  const votesScope = VOTES_SCOPE.exec(scope);
  if (votesScope !== null) {
    const [, family = '', congressText = '', sessionText = ''] = votesScope;
    return sessionVotes(family, Number(congressText), Number(sessionText), scope);
  }
  const indianaBills = INDIANA_BILLS_SCOPE.exec(scope);
  if (indianaBills?.[1] !== undefined) {
    return { kind: 'indiana-bills', session: indianaBills[1] };
  }
  return { kind: 'unknown', scope };
}
