/**
 * FEDERAL DETAIL PENDING (M2-18 U3): federal bills still without their detail (`detail_fetched_at`
 * null), each with the number of succeeded, finished `federal:bills:<congress>` runs that started
 * after the bill was created. Every such run could have hydrated it (partial bills rank first in
 * the hydration queue), whatever its `--hydrate` budget, so a schedule that never hydrates shows up
 * here too. Read-only, inside QA's snapshot; `ingest_runs_scope_idx` serves the correlated count.
 */
import type { DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { QaFederalDetailPending, QaPendingFederalBill } from '../qa-report.js';
import { QA_THRESHOLDS } from '../qa-thresholds.js';
import { countSchema, selectRows } from './sql-rows.js';

/** At most this many overdue bills are listed per congress. */
export const FEDERAL_DETAIL_PENDING_LIST_LIMIT = 20;

const pendingRowSchema = z.object({
  congress: z.string(),
  slug: z.string(),
  runs_since_created: countSchema,
});

type PendingRow = z.output<typeof pendingRowSchema>;

/** Pure: one entry per congress (in input order), from rows sorted by congress, runs desc, slug. */
export function groupFederalDetailPending(
  rows: readonly PendingRow[],
  warnRuns: number,
): readonly QaFederalDetailPending[] {
  const congresses = [...new Set(rows.map((row) => row.congress))];
  return congresses.map((congress) => {
    const bills: readonly QaPendingFederalBill[] = rows
      .filter((row) => row.congress === congress)
      .map((row) => ({ slug: row.slug, runsSinceCreated: row.runs_since_created }));
    const overdue = bills.filter((bill) => bill.runsSinceCreated >= warnRuns);
    return {
      congress,
      scope: `federal:bills:${congress}`,
      partialBills: bills.length,
      overdue: overdue.slice(0, FEDERAL_DETAIL_PENDING_LIST_LIMIT),
      overdueAtWarn: overdue.length,
      overdueAtFail: bills.filter((bill) => bill.runsSinceCreated >= 2 * warnRuns).length,
      maxRunsSinceCreated: bills.reduce((most, bill) => Math.max(most, bill.runsSinceCreated), 0),
    };
  });
}

/** Partial federal bills grouped per congress, oldest (most runs) first. */
export async function readFederalDetailPending(
  executor: DatabaseExecutor,
  warnRuns: number = QA_THRESHOLDS.federalDetailPendingRunsWarn,
): Promise<readonly QaFederalDetailPending[]> {
  const rows = await selectRows(
    executor,
    sql`select s.identifier as congress, b.slug,
               (select count(*) from ingest_runs r
                 where r.scope = 'federal:bills:' || s.identifier
                   and r.status = 'succeeded' and r.finished_at is not null
                   and r.started_at > b.created_at)::int as runs_since_created
          from bills b
          join legislative_sessions s on s.id = b.session_id
         where b.source = 'congress_gov' and b.detail_fetched_at is null
         order by s.identifier, runs_since_created desc, b.slug collate "C"`,
    pendingRowSchema,
  );
  return groupFederalDetailPending(rows, warnRuns);
}
