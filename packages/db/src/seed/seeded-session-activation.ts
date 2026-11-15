/**
 * Which seeded sessions a seed run activates (the session cutover, card M2-12). Pure.
 */
import type { LegislativeSessionInsert } from '../schema/legislation.js';

/** A `legislative_sessions` natural key. */
export interface SessionNaturalKey {
  readonly level: LegislativeSessionInsert['level'];
  readonly identifier: string;
}

function keyText(key: SessionNaturalKey): string {
  return `${key.level}:${key.identifier}`;
}

/**
 * The seeded sessions marked `isActive` that the database does not hold yet, i.e. the ones this
 * run inserts as active. For each, `seedAll` demotes every other session of the same level.
 *
 * A session that already exists is never returned: after insert, ingest owns `is_active`, so a
 * re-seed never re-activates a session ingest has since demoted.
 *
 * Throws `RangeError` when the seeded list marks two sessions of one level active, because that
 * would leave the level with no single active session.
 */
export function selectSeededSessionsToActivate(
  seededSessions: ReadonlyArray<LegislativeSessionInsert>,
  existingSessionKeys: ReadonlyArray<SessionNaturalKey>,
): ReadonlyArray<SessionNaturalKey> {
  const activeSeeded = seededSessions.filter((session) => session.isActive === true);
  const activeLevels = activeSeeded.map((session) => session.level);
  const repeatedLevel = activeLevels.find((level, index) => activeLevels.indexOf(level) !== index);
  if (repeatedLevel !== undefined) {
    throw new RangeError(
      `selectSeededSessionsToActivate: more than one seeded ${repeatedLevel} session is active`,
    );
  }
  const existing = new Set(existingSessionKeys.map(keyText));
  return activeSeeded
    .map((session) => ({ level: session.level, identifier: session.identifier }))
    .filter((key) => !existing.has(keyText(key)));
}
