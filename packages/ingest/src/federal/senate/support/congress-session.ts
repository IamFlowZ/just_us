// TODO(M1-08): consolidate with common/ (M1-04's FederalWriter.ensureCongressSession).
import {
  type DatabaseExecutor,
  type LegislativeSessionInsert,
  legislativeSessions,
  upsertByNaturalKey,
} from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { congressEndDate, congressSessionName, congressStartDate } from './calendar.js';

/** The legislative_sessions row a Congress gets when nothing created it yet (the M1-02 seed values for the 119th). */
export function congressSessionRow(congress: number): LegislativeSessionInsert {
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
export async function findCongressSessionId(
  executor: DatabaseExecutor,
  congress: number,
): Promise<string | null> {
  const [row] = await executor
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(
        eq(legislativeSessions.level, 'federal'),
        eq(legislativeSessions.identifier, String(congress)),
      ),
    );
  return row?.id ?? null;
}

/**
 * Insert-if-absent of the federal session row for `congress` (`managedColumns: []`: an existing
 * row, seeded or written by M1-04, is never modified), then its id.
 */
export async function ensureCongressSession(
  executor: DatabaseExecutor,
  congress: number,
): Promise<string> {
  await upsertByNaturalKey(executor, legislativeSessions, [congressSessionRow(congress)], {
    conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
    managedColumns: [],
  });
  const sessionId = await findCongressSessionId(executor, congress);
  if (sessionId === null) {
    throw new Error(
      `legislative_sessions row for Congress ${congress} is missing after its upsert`,
    );
  }
  return sessionId;
}
