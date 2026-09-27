/**
 * Round 2 (delta): `migrations.integration.test.ts` (the fix-up pass) proved the planner uses
 * `votes_date_idx` for `order by voted_on desc`. Review finding 5 named three more descending
 * indexes affected by the same `DESC NULLS LAST` bug: `bills_session_idx`, `ingest_runs_scope_idx`,
 * and `sponsorships_legislator_idx`. This file proves the fix for the two composite ones the task
 * calls out (`bills_session_idx`, `ingest_runs_scope_idx`) using the pattern the fix-up established,
 * plus `bill_actions_date_idx`.
 *
 * Note: `bill_actions_date_idx` is a plain ascending index (`index('bill_actions_date_idx').on(table.actedOn)`
 * in schema/legislation.ts, matching `create index bill_actions_date_idx on bill_actions (acted_on)` in
 * docs/design/schema.md) — it was never one of the five review findings, which cite only
 * `votes.ts:84`, `legislation.ts:100,191`, and `operations.ts:26`. A plain ascending btree index can
 * still serve `order by ... desc` via a backward scan (Postgres's default DESC is NULLS FIRST, the
 * mirror image of ASC's default NULLS LAST), so this is a confirmation that it already works, not a
 * regression test for a fixed bug.
 */
import { describe, expect, it } from 'vitest';
import type { DatabaseHandle } from './client.js';
import { applyMigrations } from './migrations.js';
import { withFreshDatabase } from './testing/fresh-database.js';

interface ExplainRow {
  readonly 'QUERY PLAN': string;
}

/**
 * Forces the planner's hand the way the fix-up's `votes_date_idx` test does (`enable_seqscan` and
 * `enable_sort` off), then asserts the plan both uses `indexName` and needs no separate Sort node.
 * Matches on `using <indexName> on`, so it accepts either a forward ("Index Scan using ... on") or
 * backward ("Index Scan Backward using ... on") scan.
 */
async function assertPlanUsesIndex(
  pool: DatabaseHandle['pool'],
  text: string,
  params: ReadonlyArray<unknown>,
  indexName: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('set enable_seqscan = off');
    await client.query('set enable_sort = off');
    const plan = await client.query<ExplainRow>(text, [...params]);
    const planText = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
    expect(planText).toContain(`using ${indexName} on`);
    expect(planText).not.toContain('Sort');
  } finally {
    await client.query('reset all');
    client.release();
  }
}

describe('descending index direction: the other indexes from review finding 5', () => {
  it('bills_session_idx serves `where session_id = $1 order by latest_action_on desc`', async () => {
    await withFreshDatabase(async ({ handle }) => {
      await applyMigrations(handle);
      await assertPlanUsesIndex(
        handle.pool,
        'explain select id from bills where session_id = $1 order by latest_action_on desc limit 10',
        ['00000000-0000-0000-0000-000000000000'],
        'bills_session_idx',
      );
    });
  }, 30_000);

  it('ingest_runs_scope_idx serves `where scope = $1 order by started_at desc`', async () => {
    await withFreshDatabase(async ({ handle }) => {
      await applyMigrations(handle);
      await assertPlanUsesIndex(
        handle.pool,
        'explain select id from ingest_runs where scope = $1 order by started_at desc limit 10',
        ['federal:bills:119'],
        'ingest_runs_scope_idx',
      );
    });
  }, 30_000);

  it('bill_actions_date_idx (ascending) still serves a plain `order by acted_on desc` via a backward scan', async () => {
    await withFreshDatabase(async ({ handle }) => {
      await applyMigrations(handle);
      await assertPlanUsesIndex(
        handle.pool,
        'explain select id from bill_actions order by acted_on desc limit 10',
        [],
        'bill_actions_date_idx',
      );
    });
  }, 30_000);
});
