/** Loads the jurisdiction's sessions (design §3.10, §4.1): one transaction for the whole list. */
import {
  type DatabaseExecutor,
  legislativeSessions,
  type UpsertOutcomeCounts,
  upsertByNaturalKey,
  withTransaction,
} from '@just-us/db';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { SessionMapping } from '../map/map-sessions.js';

/** What the sessions load did. */
export interface SessionsLoadOutcome extends UpsertOutcomeCounts {
  /** Rows whose null start_on / end_on were filled from Open States. */
  readonly datesFilled: number;
  /** Rows whose is_active flipped. */
  readonly activeChanged: number;
  readonly sessionIdByIdentifier: ReadonlyMap<string, string>;
}

/**
 * One transaction:
 *  1. upsert on (level, identifier) owning name, classification and raw (new rows are inserted with
 *     every column);
 *  2. start_on / end_on are only ever filled when null: the seeded 2026 dates (researched) survive
 *     Open States' placeholder dates (F7);
 *  3. is_active = (identifier = the derived active session) for every state row, so exactly one is
 *     active;
 *  4. the state sessions' ids are read back.
 */
export async function loadSessions(
  executor: DatabaseExecutor,
  mapping: SessionMapping,
): Promise<SessionsLoadOutcome> {
  return withTransaction(executor, async (transaction) => {
    const upserted = await upsertByNaturalKey(transaction, legislativeSessions, mapping.rows, {
      conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
      managedColumns: ['name', 'classification', 'raw'],
    });
    let datesFilled = 0;
    for (const row of mapping.rows) {
      if (row.startOn === null && row.endOn === null) {
        continue;
      }
      const filled = await transaction
        .update(legislativeSessions)
        .set({
          startOn: sql`coalesce(${legislativeSessions.startOn}, ${row.startOn}::date)`,
          endOn: sql`coalesce(${legislativeSessions.endOn}, ${row.endOn}::date)`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(legislativeSessions.level, 'state'),
            eq(legislativeSessions.identifier, row.identifier),
            or(
              row.startOn === null ? sql`false` : isNull(legislativeSessions.startOn),
              row.endOn === null ? sql`false` : isNull(legislativeSessions.endOn),
            ),
          ),
        )
        .returning({ id: legislativeSessions.id });
      datesFilled += filled.length;
    }
    const flipped = await transaction
      .update(legislativeSessions)
      .set({
        isActive: sql`(${legislativeSessions.identifier} = ${mapping.activeIdentifier})`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(legislativeSessions.level, 'state'),
          sql`${legislativeSessions.isActive} is distinct from (${legislativeSessions.identifier} = ${mapping.activeIdentifier})`,
        ),
      )
      .returning({ id: legislativeSessions.id });
    const stored = await transaction
      .select({ id: legislativeSessions.id, identifier: legislativeSessions.identifier })
      .from(legislativeSessions)
      .where(eq(legislativeSessions.level, 'state'));
    return {
      ...upserted,
      datesFilled,
      activeChanged: flipped.length,
      sessionIdByIdentifier: new Map(stored.map((row) => [row.identifier, row.id])),
    };
  });
}
