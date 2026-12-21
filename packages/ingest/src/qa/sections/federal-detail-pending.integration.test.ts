/**
 * M2-18 U3 against Postgres: only succeeded, finished `federal:bills:<congress>` runs that started
 * after a partial bill was created count; a hydrated bill is absent; bills group per congress; and
 * at 2N runs `just qa` exits 3 with the --hydrate remedy.
 */
import { bills, ingestRuns, legislativeSessions, seedAll } from '@just-us/db';
import { createSecret, type Env } from '@just-us/shared';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QA_EXIT_CODES, runQaCommand } from '../../commands/qa.js';
import { ensureCongressSession } from '../../federal/congress-session.js';
import { useIsolatedTestDatabase } from '../../federal/testing/isolated-test-database.js';
import { QA_THRESHOLDS } from '../qa-thresholds.js';
import { readFederalDetailPending } from './federal-detail-pending.js';

const database = useIsolatedTestDatabase();
const CREATED_AT = new Date('2026-10-01T00:00:00Z');
const HOUR_MS = 3_600_000;

async function sessionId(identifier: string): Promise<string> {
  const [row] = await database.db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(
      and(eq(legislativeSessions.level, 'federal'), eq(legislativeSessions.identifier, identifier)),
    );
  if (row === undefined) {
    throw new Error(`no federal session ${identifier}`);
  }
  return row.id;
}

async function federalBill(input: {
  readonly congress: string;
  readonly number: number;
  readonly hydrated?: boolean;
  readonly createdAt?: Date;
}): Promise<void> {
  await database.db.insert(bills).values({
    level: 'federal',
    source: 'congress_gov',
    sourceId: `${input.congress}-hr-${input.number}`,
    sessionId: await sessionId(input.congress),
    chamber: 'house',
    billType: 'hr',
    number: input.number,
    identifier: `H.R. ${input.number}`,
    slug: `hr-${input.number}-${input.congress}`,
    title: `H.R. ${input.number}`,
    detailFetchedAt: input.hydrated === true ? CREATED_AT : null,
    createdAt: input.createdAt ?? CREATED_AT,
  });
}

async function billsRun(input: {
  readonly congress: string;
  readonly startedAt: Date;
  readonly status?: 'succeeded' | 'failed' | 'running';
}): Promise<void> {
  const status = input.status ?? 'succeeded';
  await database.db.insert(ingestRuns).values({
    source: 'congress_gov',
    scope: `federal:bills:${input.congress}`,
    startedAt: input.startedAt,
    finishedAt: status === 'running' ? null : new Date(input.startedAt.getTime() + 60_000),
    status,
  });
}

/** `count` succeeded runs, hourly, starting one hour after CREATED_AT. */
async function hourlyRuns(congress: string, count: number): Promise<void> {
  for (let index = 1; index <= count; index += 1) {
    await billsRun({ congress, startedAt: new Date(CREATED_AT.getTime() + index * HOUR_MS) });
  }
}

beforeEach(async () => {
  await seedAll(database.db);
  // The 120th Congress is not seeded; ingest creates it the same way.
  await ensureCongressSession(database.db, 120);
});

describe('readFederalDetailPending', () => {
  it('counts only succeeded, finished runs of the congress that started after created_at', async () => {
    await federalBill({ congress: '119', number: 1 });
    await federalBill({ congress: '119', number: 2, hydrated: true });
    // Before creation, the creating run itself (same instant), failed, running, another congress.
    await billsRun({ congress: '119', startedAt: new Date(CREATED_AT.getTime() - HOUR_MS) });
    await billsRun({ congress: '119', startedAt: CREATED_AT });
    await billsRun({
      congress: '119',
      startedAt: new Date(CREATED_AT.getTime() + HOUR_MS),
      status: 'failed',
    });
    await billsRun({
      congress: '119',
      startedAt: new Date(CREATED_AT.getTime() + 2 * HOUR_MS),
      status: 'running',
    });
    await billsRun({ congress: '120', startedAt: new Date(CREATED_AT.getTime() + 3 * HOUR_MS) });
    // The only two that count.
    await billsRun({ congress: '119', startedAt: new Date(CREATED_AT.getTime() + 4 * HOUR_MS) });
    await billsRun({ congress: '119', startedAt: new Date(CREATED_AT.getTime() + 5 * HOUR_MS) });

    expect(await readFederalDetailPending(database.db)).toEqual([
      {
        congress: '119',
        scope: 'federal:bills:119',
        partialBills: 1,
        overdue: [],
        overdueAtWarn: 0,
        overdueAtFail: 0,
        maxRunsSinceCreated: 2,
      },
    ]);
  });

  it('groups per congress; overdue lists bills at ≥ N runs, most runs first then slug', async () => {
    const warn = QA_THRESHOLDS.federalDetailPendingRunsWarn;
    await federalBill({ congress: '119', number: 10 });
    await federalBill({ congress: '119', number: 9 });
    await federalBill({
      congress: '119',
      number: 3,
      createdAt: new Date(CREATED_AT.getTime() + 3 * HOUR_MS + 1),
    });
    await federalBill({ congress: '120', number: 1 });
    await hourlyRuns('119', warn + 2);

    const pending = await readFederalDetailPending(database.db);
    expect(pending.map((entry) => entry.congress)).toEqual(['119', '120']);
    expect(pending[0]).toEqual({
      congress: '119',
      scope: 'federal:bills:119',
      partialBills: 3,
      overdue: [
        { slug: 'hr-10-119', runsSinceCreated: warn + 2 },
        { slug: 'hr-9-119', runsSinceCreated: warn + 2 },
      ],
      overdueAtWarn: 2,
      overdueAtFail: 0,
      maxRunsSinceCreated: warn + 2,
    });
    expect(pending[1]).toMatchObject({ congress: '120', partialBills: 1, maxRunsSinceCreated: 0 });
  });
});

describe('just qa with a federal bill pending for 2N runs', () => {
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errors.mockRestore();
  });

  it('exits 3 and names the bill and the --hydrate remedy', async () => {
    await federalBill({ congress: '119', number: 77 });
    await hourlyRuns('119', 2 * QA_THRESHOLDS.federalDetailPendingRunsWarn);
    const chunks: string[] = [];
    const env: Env = {
      DATABASE_URL: createSecret('DATABASE_URL', database.connectionString),
      LOG_LEVEL: 'silent',
    };
    const exit = await runQaCommand(
      {},
      {
        loadEnv: () => env,
        clock: { now: () => Date.parse('2026-10-03T00:00:00Z'), sleep: () => Promise.resolve() },
        writeStdout: (text) => chunks.push(text),
      },
    );
    expect(exit).toBe(QA_EXIT_CODES.checksFailed);
    const text = chunks.join('');
    expect(text).toMatch(/FAIL\s+federal-detail-pending/);
    expect(text).toContain('oldest: hr-77-119 after 24 runs');
    expect(text).toContain('just ingest federal --congress 119 --only bills --hydrate');
    expect(text).toContain('  federal:bills:119: 1 without detail; most runs since created 24');
  });
});
