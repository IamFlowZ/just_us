/** M2-18 U1, tester round: the federal run lock blocks the repair; a refused run releases the Indiana lock it took. */
import { billActions, bills, legislativeSessions, seedAll } from '@just-us/db';
import { createSecret, type Env } from '@just-us/shared';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEDERAL_INGEST_ADVISORY_LOCK_KEY } from '../federal/run-federal-ingest.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from '../indiana/command/run-indiana-ingest.js';
import { REPAIR_EXIT_CODES, runRepairLatestActionsCommand } from './repair-latest-actions.js';

const database = useIsolatedTestDatabase();
const env = (): Env => ({
  DATABASE_URL: createSecret('DATABASE_URL', database.connectionString),
  LOG_LEVEL: 'silent',
});

async function seedStaleIndianaBill(): Promise<void> {
  const [session] = await database.db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2026')));
  if (session === undefined) throw new Error('no session');
  const [bill] = await database.db
    .insert(bills)
    .values({
      level: 'state',
      source: 'openstates',
      sourceId: 'adv-1',
      sessionId: session.id,
      chamber: 'house',
      billType: 'HB',
      number: 1,
      identifier: 'HB 1',
      slug: 'hb-1-2026',
      title: 't',
      latestActionOn: '2026-01-01',
      latestActionText: 'old',
    })
    .returning({ id: bills.id });
  if (bill === undefined) throw new Error('no bill');
  await database.db
    .insert(billActions)
    .values([
      {
        billId: bill.id,
        sequence: 1,
        actedOn: '2026-02-01',
        description: 'new',
        sourceKey: 'order:1',
      },
    ]);
}

describe('repair-latest-actions locks (tester)', () => {
  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    await seedAll(database.db);
    await seedStaleIndianaBill();
    errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => errors.mockRestore());

  const run = (options: unknown, lines: string[] = []): Promise<number> =>
    runRepairLatestActionsCommand(options, { loadEnv: env, writeStderr: (t) => lines.push(t) });

  async function stored(): Promise<string | null> {
    const [row] = await database.db
      .select({ t: bills.latestActionText })
      .from(bills)
      .where(eq(bills.slug, 'hb-1-2026'));
    return row?.t ?? null;
  }

  it('federal lock held: exit 1, the real repair writes nothing, even for the Indiana bill; lock names the key', async () => {
    const holder = new pg.Client({ connectionString: database.connectionString });
    await holder.connect();
    try {
      await holder.query('select pg_advisory_lock($1)', [FEDERAL_INGEST_ADVISORY_LOCK_KEY]);
      expect(await run({})).toBe(REPAIR_EXIT_CODES.failure);
      expect(String(errors.mock.calls.at(-1)?.[0])).toContain(
        `advisory lock ${FEDERAL_INGEST_ADVISORY_LOCK_KEY}`,
      );
      expect(await stored()).toBe('old');
      // --source openstates does not need the federal lock
      expect(await run({ source: 'openstates' })).toBe(REPAIR_EXIT_CODES.ok);
      expect(await stored()).toBe('new');
    } finally {
      await holder.end();
    }
  });

  it('after a refused run, the Indiana lock the command took is free again', async () => {
    const holder = new pg.Client({ connectionString: database.connectionString });
    await holder.connect();
    try {
      await holder.query('select pg_advisory_lock($1)', [FEDERAL_INGEST_ADVISORY_LOCK_KEY]);
      expect(await run({})).toBe(REPAIR_EXIT_CODES.failure);
      const probe = await holder.query<{ got: boolean }>('select pg_try_advisory_lock($1) as got', [
        INDIANA_INGEST_ADVISORY_LOCK_KEY,
      ]);
      expect(probe.rows[0]?.got).toBe(true);
      await holder.query('select pg_advisory_unlock($1)', [INDIANA_INGEST_ADVISORY_LOCK_KEY]);
    } finally {
      await holder.end();
    }
  });

  it('a dry run with the Indiana lock held is also refused (reads need the same quiet)', async () => {
    const holder = new pg.Client({ connectionString: database.connectionString });
    await holder.connect();
    try {
      await holder.query('select pg_advisory_lock($1)', [INDIANA_INGEST_ADVISORY_LOCK_KEY]);
      expect(await run({ dryRun: true })).toBe(REPAIR_EXIT_CODES.failure);
    } finally {
      await holder.end();
    }
  });

  it('writes no ingest_runs row', async () => {
    await run({});
    const result = await database.pool.query('select count(*)::int as n from ingest_runs');
    expect(result.rows[0]?.n).toBe(0);
  });
});
