/** Jurisdiction sessions → `legislative_sessions` rows (design §3.6, §4.1). Pure. */
import type { LegislativeSessionInsert } from '@just-us/db';
import type { OpenStatesJurisdictionDto, OpenStatesLegislativeSessionDto } from '../client/dtos.js';
import { SESSION_CLASSIFICATION_BY_OPENSTATES } from '../constants.js';
import { isIsoDate } from './calendar-dates.js';
import type { MappingIssue } from './mapping-issues.js';
import type { OwnedColumns } from './owned-columns.js';

/** One `legislative_sessions` row as the Indiana ingest writes it. */
export type IndianaSessionRow = OwnedColumns<
  LegislativeSessionInsert,
  'level' | 'identifier' | 'name' | 'classification' | 'startOn' | 'endOn' | 'isActive' | 'raw'
>;

/** The mapped session list. */
export interface SessionMapping {
  /** level 'state'; raw = the session DTO including downloads[]. */
  readonly rows: readonly IndianaSessionRow[];
  /** The derived active session (F1). */
  readonly activeIdentifier: string;
  readonly issues: readonly MappingIssue[];
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

function toDateOrNull(value: string): string | null {
  const trimmed = value.trim();
  return isIsoDate(trimmed) ? trimmed : null;
}

function mapClassification(classification: string): {
  readonly value: string;
  readonly known: boolean;
} {
  const known = Object.hasOwn(SESSION_CLASSIFICATION_BY_OPENSTATES, classification);
  if (!known) {
    return { value: classification, known: false };
  }
  const mapped: string =
    SESSION_CLASSIFICATION_BY_OPENSTATES[
      classification as keyof typeof SESSION_CLASSIFICATION_BY_OPENSTATES
    ];
  return { value: mapped, known: true };
}

/**
 * The active session: the latest start_date (sessions without one sort first), ties → the greatest
 * identifier. The API has no active flag (F1); this matches the scraper's own `active` in practice.
 */
export function deriveActiveSessionIdentifier(
  sessions: readonly OpenStatesLegislativeSessionDto[],
): string {
  const [latest] = [...sessions].sort(
    (left, right) =>
      compareCodeUnits(toDateOrNull(right.start_date) ?? '', toDateOrNull(left.start_date) ?? '') ||
      compareCodeUnits(right.identifier, left.identifier),
  );
  if (latest === undefined) {
    throw new RangeError('deriveActiveSessionIdentifier: the jurisdiction lists no sessions');
  }
  return latest.identifier;
}

/**
 * One row per session. classification: primary/'' → 'regular', special → 'special', anything else
 * passed through with an issue. start_on/end_on from 'YYYY-MM-DD' ('' → null). is_active: exactly
 * one row, the derived active session.
 */
export function mapJurisdictionSessions(jurisdiction: OpenStatesJurisdictionDto): SessionMapping {
  const activeIdentifier = deriveActiveSessionIdentifier(jurisdiction.legislative_sessions);
  const issues: MappingIssue[] = [];
  const rows = jurisdiction.legislative_sessions.map((session): IndianaSessionRow => {
    const classification = mapClassification(session.classification);
    if (!classification.known) {
      issues.push({
        kind: 'unrecognized-session-classification',
        detail: `${session.identifier}: ${session.classification}`,
      });
    }
    return {
      level: 'state',
      identifier: session.identifier,
      name: session.name,
      classification: classification.value,
      startOn: toDateOrNull(session.start_date),
      endOn: toDateOrNull(session.end_date),
      isActive: session.identifier === activeIdentifier,
      raw: session,
    };
  });
  return { rows, activeIdentifier, issues };
}
