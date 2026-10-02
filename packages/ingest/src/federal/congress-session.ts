/**
 * The federal `legislative_sessions` row of a Congress (extracted from M1-04's writer by M1-08, so the
 * House, the bills step and the Senate step share one definition). The values are computed facts of
 * the 20th-Amendment calendar, byte-equal to the M1-02 seed for the 119th.
 */
import type { DatabaseExecutor } from '@just-us/db';
import {
  ensureLegislativeSession,
  findLegislativeSessionId,
  type LegislativeSessionRow,
} from '../common/legislative-sessions.js';
import { congressEndDate, congressSessionName, congressStartDate } from './calendar.js';

/** The `legislative_sessions` row of a congress (byte-equal to the M1-02 seed for the 119th). */
export function congressSessionRow(congress: number): LegislativeSessionRow {
  return {
    level: 'federal',
    identifier: String(congress),
    name: congressSessionName(congress),
    classification: 'regular',
    startOn: congressStartDate(congress),
    endOn: congressEndDate(congress),
  };
}

/** The id of the federal session row for `congress`, or null when none exists. */
export function findCongressSessionId(
  executor: DatabaseExecutor,
  congress: number,
): Promise<string | null> {
  return findLegislativeSessionId(executor, 'federal', String(congress));
}

/**
 * Upserts the congress's session row on (federal, '119'), managing name, classification and dates
 * (re-asserting computed facts is harmless and self-healing; an unchanged row is not written), and
 * returns its id. Takes an executor, so a vote's transaction can call it.
 */
export function ensureCongressSession(
  executor: DatabaseExecutor,
  congress: number,
): Promise<string> {
  return ensureLegislativeSession(executor, congressSessionRow(congress));
}
