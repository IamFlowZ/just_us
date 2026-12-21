/**
 * `ingest repair-latest-actions` end to end against an isolated database (M2-18 U1): two drifted
 * Indiana bills and a current federal one. Dry run reports 2/0 and writes nothing; the repair
 * changes 2; a second run changes 0; a held run lock is exit 1; a bad --source is exit 2.
 */
import { billActions, bills, legislativeSessions, seedAll } from '@just-us/db';
import { createSecret, type Env } from '@just-us/shared';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from '../indiana/command/run-indiana-ingest.js';
import { REPAIR_EXIT_CODES, runRepairLatestActionsCommand } from './repair-latest-actions.js';

const database = useIsolatedTestDatabase();

function testEnv(): Env {
  return {
    DATABASE_URL: createSecret('DATABASE_URL', database.connectionString),
    LOG_LEVEL: 'silent',
  };
}

async function sessionId(level: 'state' | 'federal', identifier: string): Promise<string> {
  const [session] = await database.db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, level), eq(legislativeSessions.identifier, identifier)),
    );
  if (session === undefined) {
    throw new Error(`no ${level} session ${identifier}`);
  }
  return session.id;
}

interface SeededAction {
  readonly sequence: number;
  readonly actedOn: string;
  readonly description: string;
}

async function seedBill(input: {
  readonly source: 'openstates' | 'congress_gov';
  readonly slug: string;
  readonly number: number;
  readonly stored: { readonly on: string; readonly text: string };
  readonly actions: readonly SeededAction[];
}): Promise<string> {
  const federal = input.source === 'congress_gov';
  const [bill] = await database.db
    .insert(bills)
    .values({
      level: federal ? 'federal' : 'state',
      source: input.source,
      sourceId: `test-${input.slug}`,
      sessionId: await sessionId(federal ? 'federal' : 'state', federal ? '119' : '2026'),
      chamber: 'house',
      billType: federal ? 'hr' : 'HB',
      number: input.number,
      identifier: `${federal ? 'H.R.' : 'HB'} ${input.number}`,
      slug: input.slug,
      title: input.slug,
      latestActionOn: input.stored.on,
      latestActionText: input.stored.text,
    })
    .returning({ id: bills.id });
  if (bill === undefined) {
    throw new Error('bill insert returned no row');
  }
  await database.db.insert(billActions).values(
    input.actions.map((action) => ({
      billId: bill.id,
      sequence: action.sequence,
      actedOn: action.actedOn,
      description: action.description,
      sourceKey: `order:${action.sequence}`,
    })),
  );
  return bill.id;
}

async function storedLatest(slug: string): Promise<{ on: string | null; text: string | null }> {
  const [row] = await database.db
    .select({ on: bills.latestActionOn, text: bills.latestActionText })
    .from(bills)
    .where(eq(bills.slug, slug));
  if (row === undefined) {
    throw new Error(`no bill ${slug}`);
  }
  return row;
}

/** HB 1001 (2026) shape: the last action by order is older than the newest one. */
const NOT_DATE_ORDERED: readonly SeededAction[] = [
  { sequence: 24, actedOn: '2026-03-04', description: 'Signed by the Governor' },
  { sequence: 25, actedOn: '2026-02-27', description: 'Signed by the President Pro Tempore' },
];
const STALE = { on: '2026-02-27', text: 'Signed by the President Pro Tempore' };

describe('runRepairLatestActionsCommand', () => {
  let stderrLines: string[];
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    await seedAll(database.db);
    await seedBill({
      source: 'openstates',
      slug: 'hb-1001-2026',
      number: 1001,
      stored: STALE,
      actions: NOT_DATE_ORDERED,
    });
    await seedBill({
      source: 'openstates',
      slug: 'hb-1003-2026',
      number: 1003,
      stored: STALE,
      actions: NOT_DATE_ORDERED,
    });
    // Federal: two same-day actions; the lower sequence is the newest (the API's latestAction).
    await seedBill({
      source: 'congress_gov',
      slug: 'hconres-107-119',
      number: 107,
      stored: { on: '2026-05-29', text: 'Referred to the House Committee on the Judiciary.' },
      actions: [
        {
          sequence: 1,
          actedOn: '2026-05-29',
          description: 'Referred to the House Committee on the Judiciary.',
        },
        { sequence: 2, actedOn: '2026-05-29', description: 'Submitted in House' },
      ],
    });
    stderrLines = [];
    errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errors.mockRestore();
  });

  const run = (options: unknown): Promise<number> =>
    runRepairLatestActionsCommand(options, {
      loadEnv: testEnv,
      writeStderr: (text) => stderrLines.push(text),
    });

  it('dry run reports 2 drifted Indiana bills and 0 federal, and writes nothing', async () => {
    expect(await run({ dryRun: true })).toBe(REPAIR_EXIT_CODES.ok);
    expect(stderrLines).toEqual([
      'repair-latest-actions: openstates: 2 bills with live actions, 2 drifted (hb-1001-2026, hb-1003-2026, …) (dry run: nothing written)\n',
      'repair-latest-actions: congress_gov: 1 bills with live actions, 0 drifted (dry run: nothing written)\n',
    ]);
    expect(await storedLatest('hb-1001-2026')).toEqual(STALE);
  });

  it('repairs 2, then a second run changes 0', async () => {
    expect(await run({})).toBe(REPAIR_EXIT_CODES.ok);
    expect(stderrLines[0]).toContain('openstates: 2 bills with live actions, 2 changed');
    expect(stderrLines[1]).toContain('congress_gov: 1 bills with live actions, 0 changed');
    expect(await storedLatest('hb-1001-2026')).toEqual({
      on: '2026-03-04',
      text: 'Signed by the Governor',
    });
    expect(await storedLatest('hconres-107-119')).toEqual({
      on: '2026-05-29',
      text: 'Referred to the House Committee on the Judiciary.',
    });

    stderrLines = [];
    expect(await run({})).toBe(REPAIR_EXIT_CODES.ok);
    expect(stderrLines[0]).toContain('openstates: 2 bills with live actions, 0 changed');
  });

  it('--source limits the repair to one source', async () => {
    expect(await run({ source: 'congress_gov' })).toBe(REPAIR_EXIT_CODES.ok);
    expect(stderrLines).toHaveLength(1);
    expect(await storedLatest('hb-1001-2026')).toEqual(STALE);
  });

  it('exits 1 and writes nothing while the Indiana run lock is held', async () => {
    const holder = new pg.Client({ connectionString: database.connectionString });
    await holder.connect();
    try {
      await holder.query('select pg_advisory_lock($1)', [INDIANA_INGEST_ADVISORY_LOCK_KEY]);
      expect(await run({})).toBe(REPAIR_EXIT_CODES.failure);
      expect(String(errors.mock.calls.at(-1)?.[0])).toContain(
        `advisory lock ${INDIANA_INGEST_ADVISORY_LOCK_KEY}`,
      );
      expect(await storedLatest('hb-1001-2026')).toEqual(STALE);
    } finally {
      await holder.end();
    }
  });

  it('exits 2 on a bad --source or an unknown argument, before any I/O', async () => {
    const neverLoaded = vi.fn((): Env => {
      throw new Error('the environment must not be read on a usage error');
    });
    expect(
      await runRepairLatestActionsCommand({ source: 'manual' }, { loadEnv: neverLoaded }),
    ).toBe(REPAIR_EXIT_CODES.invalidUsage);
    expect(
      await runRepairLatestActionsCommand(
        { unexpectedArguments: ['now'] },
        { loadEnv: neverLoaded },
      ),
    ).toBe(REPAIR_EXIT_CODES.invalidUsage);
    expect(neverLoaded).not.toHaveBeenCalled();
  });
});
