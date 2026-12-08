/**
 * Operational events ingest emits (M1-12 AC8): the SourceDataError invariants a human must notice
 * although the run stopped cleanly. Pure.
 */
import type { OperationalEventInput, OperationalEventSeverity } from '@just-us/shared';
import { SourceDataError } from './errors.js';

/** Operational-event kinds ingest emits. Each matches the invariant or failure kind it reports. */
export const INGEST_OPERATIONAL_EVENT_KINDS = {
  /** A Senate menu refused (empty, stale, too many vanished): nothing marked, no full pass. */
  menuLostVotes: 'menu-lost-votes',
  /** A Senate menu missing although the scope has stored live votes: the run failed. */
  menuUnavailable: 'menu-unavailable',
} as const;
/** One of the values of {@link INGEST_OPERATIONAL_EVENT_KINDS}. */
export type IngestOperationalEventKind =
  (typeof INGEST_OPERATIONAL_EVENT_KINDS)[keyof typeof INGEST_OPERATIONAL_EVENT_KINDS];

/** SourceDataError invariants that alert when thrown, and how urgently. Any other invariant stays a counted failure. */
export const ALERTING_SOURCE_INVARIANT_SEVERITIES: Readonly<
  Record<IngestOperationalEventKind, OperationalEventSeverity>
> = Object.freeze({
  [INGEST_OPERATIONAL_EVENT_KINDS.menuLostVotes]: 'warning',
  [INGEST_OPERATIONAL_EVENT_KINDS.menuUnavailable]: 'critical',
});

function isAlertingInvariant(invariant: string): invariant is IngestOperationalEventKind {
  return Object.hasOwn(ALERTING_SOURCE_INVARIANT_SEVERITIES, invariant);
}

/**
 * The event for a SourceDataError whose invariant is in ALERTING_SOURCE_INVARIANT_SEVERITIES, with
 * the error's source, key (as subject), message (as summary) and context plus `scope`. null for any
 * other error, which stays a plain run failure.
 */
export function sourceInvariantEvent(error: unknown, scope: string): OperationalEventInput | null {
  if (!(error instanceof SourceDataError) || error.invariant === undefined) {
    return null;
  }
  const { invariant } = error;
  if (!isAlertingInvariant(invariant)) {
    return null;
  }
  return {
    kind: invariant,
    severity: ALERTING_SOURCE_INVARIANT_SEVERITIES[invariant],
    source: error.source,
    subject: error.key,
    summary: error.message,
    context: { ...error.context, scope },
  };
}
