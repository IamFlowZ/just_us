/**
 * Reference data every environment needs: Indiana's district rows and the tracked legislative
 * sessions. Safe to run repeatedly; the second run changes nothing.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { DatabaseExecutor } from '../client.js';
import { upsertByNaturalKey } from '../loaders/upsert-by-natural-key.js';
import type { UpsertOutcomeCounts } from '../loaders/upsert-outcome.js';
import { legislativeSessions } from '../schema/legislation.js';
import { districts } from '../schema/people.js';
import { withTransaction } from '../with-transaction.js';
import { buildIndianaDistrictSeedRows } from './indiana-districts.js';
import { SEEDED_LEGISLATIVE_SESSIONS } from './legislative-sessions.js';
import {
  type SessionNaturalKey,
  selectSeededSessionsToActivate,
} from './seeded-session-activation.js';

/** What `seedAll` inserted, updated, and left alone, per seeded table. */
export interface SeedReport {
  readonly districts: UpsertOutcomeCounts;
  readonly sessions: UpsertOutcomeCounts;
  /** Sessions this run inserted as active; every other session of their level was demoted. */
  readonly activatedSessions: ReadonlyArray<SessionNaturalKey>;
  /** Rows whose `is_active` this run flipped (the inserted active rows are not counted). */
  readonly sessionActiveFlagsChanged: number;
}

/**
 * Upserts the 160 Indiana districts (natural key `(code, cycle)`) and the seeded sessions
 * (natural key `(level, identifier)`) in one transaction.
 *
 * Session dates are managed: a re-seed restores them (design M1-09 §4.10).
 *
 * `legislative_sessions.is_active` is set on insert only: ingest discovers the active session at
 * runtime and owns that flag afterwards, so a re-seed never flips it back. One exception, the
 * session cutover (M2-12): when this run inserts a seeded session marked active, every other
 * session of that level is set inactive in the same transaction, so a level never ends with two
 * active sessions. It fires once, on the run that inserts the row.
 *
 * Session dates are seed-owned where the seed has the row (M1-09 A16): `start_on`/`end_on` are
 * managed, so a re-seed restores the researched, git-tracked dates; correct a date by editing the
 * seed and re-seeding. Indiana ingest fills a date only while it is null and keeps Open States' own
 * dates in `raw`; federal ingest re-asserts the computed 20th-Amendment dates, which equal the seed.
 */
export async function seedAll(executor: DatabaseExecutor): Promise<SeedReport> {
  return withTransaction(executor, async (transaction) => {
    const districtOutcome = await upsertByNaturalKey(
      transaction,
      districts,
      buildIndianaDistrictSeedRows(),
      {
        conflictTarget: [districts.code, districts.cycle],
        managedColumns: ['level', 'chamber', 'state', 'number', 'censusGeoid', 'name'],
      },
    );
    const existingSessionKeys = await transaction
      .select({ level: legislativeSessions.level, identifier: legislativeSessions.identifier })
      .from(legislativeSessions);
    const sessionsToActivate = selectSeededSessionsToActivate(
      SEEDED_LEGISLATIVE_SESSIONS,
      existingSessionKeys,
    );
    const sessionOutcome = await upsertByNaturalKey(
      transaction,
      legislativeSessions,
      SEEDED_LEGISLATIVE_SESSIONS,
      {
        conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
        managedColumns: ['name', 'classification', 'startOn', 'endOn'],
      },
    );
    let sessionActiveFlagsChanged = 0;
    for (const activated of sessionsToActivate) {
      const isTheActivatedSession = sql`(${legislativeSessions.identifier} = ${activated.identifier})`;
      const flipped = await transaction
        .update(legislativeSessions)
        .set({ isActive: isTheActivatedSession, updatedAt: sql`now()` })
        .where(
          and(
            eq(legislativeSessions.level, activated.level),
            sql`${legislativeSessions.isActive} is distinct from ${isTheActivatedSession}`,
          ),
        )
        .returning({ id: legislativeSessions.id });
      sessionActiveFlagsChanged += flipped.length;
    }
    return {
      districts: districtOutcome,
      sessions: sessionOutcome,
      activatedSessions: sessionsToActivate,
      sessionActiveFlagsChanged,
    };
  });
}

export {
  buildIndianaDistrictSeedRows,
  INDIANA_DISTRICT_CYCLE,
  INDIANA_STATE_FIPS,
  INDIANA_US_SENATE_DISTRICT_CODE,
} from './indiana-districts.js';
export { SEEDED_LEGISLATIVE_SESSIONS } from './legislative-sessions.js';
export type { SessionNaturalKey } from './seeded-session-activation.js';
