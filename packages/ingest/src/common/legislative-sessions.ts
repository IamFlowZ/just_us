/** Session lookup: `legislative_sessions` rows by (level, identifier). */
import {
  type DatabaseExecutor,
  type GovernmentLevel,
  legislativeSessions,
  upsertByNaturalKey,
} from '@just-us/db';
import { and, eq } from 'drizzle-orm';

/** What an ingest command knows about a session. */
export interface LegislativeSessionRow {
  readonly level: GovernmentLevel;
  /** Federal: '119'; state: '2026'. */
  readonly identifier: string;
  readonly name: string;
  readonly classification: string;
  readonly startOn: string | null;
  readonly endOn: string | null;
}

/** The id of the session (level, identifier), or null. */
export async function findLegislativeSessionId(
  executor: DatabaseExecutor,
  level: GovernmentLevel,
  identifier: string,
): Promise<string | null> {
  const [row] = await executor
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, level), eq(legislativeSessions.identifier, identifier)),
    );
  return row?.id ?? null;
}

/**
 * Upserts the session on (level, identifier), managing the columns the seed manages (name,
 * classification, dates; `is_active` belongs to runtime discovery), and returns its id. Unchanged
 * rows are not written.
 */
export async function ensureLegislativeSession(
  executor: DatabaseExecutor,
  row: LegislativeSessionRow,
): Promise<string> {
  await upsertByNaturalKey(executor, legislativeSessions, [row], {
    conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
    managedColumns: ['name', 'classification', 'startOn', 'endOn'],
  });
  const id = await findLegislativeSessionId(executor, row.level, row.identifier);
  if (id === null) {
    throw new Error(
      `legislative session ${row.level}:${row.identifier} missing right after its upsert`,
    );
  }
  return id;
}
