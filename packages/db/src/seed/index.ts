/**
 * Reference data every environment needs: Indiana's district rows and the tracked legislative
 * sessions. Safe to run repeatedly; the second run changes nothing.
 */
import type { DatabaseExecutor } from '../client.js';
import { upsertByNaturalKey } from '../loaders/upsert-by-natural-key.js';
import type { UpsertOutcomeCounts } from '../loaders/upsert-outcome.js';
import { legislativeSessions } from '../schema/legislation.js';
import { districts } from '../schema/people.js';
import { buildIndianaDistrictSeedRows } from './indiana-districts.js';
import { SEEDED_LEGISLATIVE_SESSIONS } from './legislative-sessions.js';

/** What `seedAll` inserted, updated, and left alone, per seeded table. */
export interface SeedReport {
  readonly districts: UpsertOutcomeCounts;
  readonly sessions: UpsertOutcomeCounts;
}

/**
 * Upserts the 160 Indiana districts (natural key `(code, cycle)`) and the seeded sessions
 * (natural key `(level, identifier)`) in one transaction.
 *
 * `legislative_sessions.is_active` is set on insert only: ingest discovers the active session at
 * runtime and owns that flag afterwards, so a re-seed never flips it back.
 */
export async function seedAll(executor: DatabaseExecutor): Promise<SeedReport> {
  return executor.transaction(async (transaction) => {
    const districtOutcome = await upsertByNaturalKey(
      transaction,
      districts,
      buildIndianaDistrictSeedRows(),
      {
        conflictTarget: [districts.code, districts.cycle],
        managedColumns: ['level', 'chamber', 'state', 'number', 'censusGeoid', 'name'],
      },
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
    return { districts: districtOutcome, sessions: sessionOutcome };
  });
}

export {
  buildIndianaDistrictSeedRows,
  INDIANA_DISTRICT_CYCLE,
  INDIANA_STATE_FIPS,
  INDIANA_US_SENATE_DISTRICT_CODE,
} from './indiana-districts.js';
export { SEEDED_LEGISLATIVE_SESSIONS } from './legislative-sessions.js';
