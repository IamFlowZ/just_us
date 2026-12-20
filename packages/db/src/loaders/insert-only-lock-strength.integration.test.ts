/**
 * M1-09 A1 and A9: the row lock an insert-only conflict takes. On conflict Postgres locks the stored
 * row before it evaluates the DO UPDATE's WHERE, in the strength the SET list implies: FOR UPDATE when
 * an assigned column belongs to a primary key or unique constraint, FOR NO KEY UPDATE otherwise. A
 * foreign-key check from a child insert takes FOR KEY SHARE on the parent row, which FOR UPDATE
 * blocks and FOR NO KEY UPDATE does not.
 *
 * Each case runs the loader inside a transaction that stays open while a second connection probes
 * the row, so the probe sees exactly the lock the loader's statement took.
 */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle } from '../client.js';
import { quotePostgresIdentifier } from '../database-admin.js';
import { billActions, bills, legislativeSessions } from '../schema/legislation.js';
import { votes } from '../schema/votes.js';
import { findPostgresError } from '../testing/postgres-errors.js';
import { singleRow } from '../testing/rows.js';
import { resolveTestDatabaseConnectionString } from '../testing/test-database.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { withTransaction } from '../with-transaction.js';
import { upsertBySourceKey } from './upsert-by-source-key.js';

/** SQLSTATE lock_not_available: NOWAIT found the row locked, or lock_timeout ran out. */
const LOCK_NOT_AVAILABLE = '55P03';
/** How long the foreign-key probe may wait before it counts as blocked. */
const FOREIGN_KEY_PROBE_LOCK_TIMEOUT = '2s';

/** What a probe from another connection got. */
type ProbeOutcome = 'granted' | 'lock-not-available';

describe('insert-only conflicts lock the stored row FOR NO KEY UPDATE (M1-09 A1, A9)', () => {
  const testDatabase = useTestDatabase();
  let probe: DatabaseHandle | undefined;

  beforeAll(() => {
    probe = createDatabase({
      connectionString: resolveTestDatabaseConnectionString(),
      maxConnections: 1,
    });
  });

  afterAll(async () => {
    await probe?.close();
  });

  /** Runs `statements` in a transaction on the probe connection, then rolls it back. */
  async function onProbeConnection(
    statements: (query: (text: string, values?: unknown[]) => Promise<unknown>) => Promise<void>,
  ): Promise<ProbeOutcome> {
    if (probe === undefined) {
      throw new Error('the probe connection is opened in beforeAll');
    }
    const client = await probe.pool.connect();
    try {
      await client.query('begin');
      try {
        await statements((text, values) => client.query(text, values));
        return 'granted';
      } catch (error) {
        if (findPostgresError(error)?.code === LOCK_NOT_AVAILABLE) {
          return 'lock-not-available';
        }
        throw error;
      } finally {
        await client.query('rollback');
      }
    } finally {
      client.release();
    }
  }

  /** `select ... for key share nowait`: the lock a foreign-key check takes, without waiting. */
  function probeKeyShare(tableName: 'bills' | 'votes', id: string): Promise<ProbeOutcome> {
    return onProbeConnection(async (query) => {
      await query(
        `select id from ${quotePostgresIdentifier(tableName)} where id = $1 for key share nowait`,
        [id],
      );
    });
  }

  /** A real foreign-key check: inserts an action for the bill, waiting at most two seconds. */
  function probeChildInsert(billId: string): Promise<ProbeOutcome> {
    return onProbeConnection(async (query) => {
      await query(`set local lock_timeout = '${FOREIGN_KEY_PROBE_LOCK_TIMEOUT}'`);
      await query(
        'insert into bill_actions (bill_id, sequence, acted_on, description, source_key) values ($1, 1, $2, $3, $4)',
        [billId, '2026-01-12', 'First reading', 'probe-action'],
      );
    });
  }

  async function createSession(): Promise<string> {
    return singleRow(
      await testDatabase.db
        .insert(legislativeSessions)
        .values({ level: 'state', identifier: '2026', name: '2026 Regular Session' })
        .returning({ id: legislativeSessions.id }),
      'session',
    ).id;
  }

  function billRow(sessionId: string) {
    return {
      level: 'state',
      source: 'openstates',
      sourceId: 'ocd-bill/lock-strength',
      sessionId,
      chamber: 'house',
      billType: 'hb',
      number: 1001,
      identifier: 'HB 1001',
      slug: 'hb-1001-2026',
      title: 'An act concerning lock strength',
    } as const;
  }

  function voteRow(sessionId: string) {
    return {
      level: 'state',
      chamber: 'house',
      source: 'openstates',
      sourceId: 'ocd-vote/lock-strength',
      sessionId,
      votedOn: '2026-01-20',
      question: 'HB 1001 - 3rd Reading',
      result: 'Passed',
    } as const;
  }

  async function insertBill(): Promise<{ readonly sessionId: string; readonly billId: string }> {
    const sessionId = await createSession();
    const [inserted] = await upsertBySourceKey(testDatabase.db, bills, [billRow(sessionId)], {
      managedColumns: [],
    });
    if (inserted?.outcome !== 'inserted') {
      throw new Error('setup expected a fresh bill');
    }
    return { sessionId, billId: inserted.id };
  }

  it('case 1: an insert-only conflict on bills leaves the row open to FOR KEY SHARE', async () => {
    const { sessionId, billId } = await insertBill();

    const probed = await withTransaction(testDatabase.db, async (transaction) => {
      const [conflicted] = await upsertBySourceKey(transaction, bills, [billRow(sessionId)], {
        managedColumns: [],
      });
      expect(conflicted?.outcome).toBe('unchanged');
      return probeKeyShare('bills', billId);
    });

    expect(probed).toBe('granted');
  });

  it('case 2: another transaction can insert a child of the conflicting bill at once (a real foreign-key check)', async () => {
    const { sessionId, billId } = await insertBill();

    const probed = await withTransaction(testDatabase.db, async (transaction) => {
      await upsertBySourceKey(transaction, bills, [billRow(sessionId)], { managedColumns: [] });
      return probeChildInsert(billId);
    });

    expect(probed).toBe('granted');
    // The probe rolled back: no action was left behind.
    expect(
      await testDatabase.db.select().from(billActions).where(eq(billActions.billId, billId)),
    ).toEqual([]);
  });

  it('case 3 (control for the slug note): managing a key column locks the row FOR UPDATE, even when nothing changes', async () => {
    const { sessionId, billId } = await insertBill();

    const probed = await withTransaction(testDatabase.db, async (transaction) => {
      const [conflicted] = await upsertBySourceKey(transaction, bills, [billRow(sessionId)], {
        managedColumns: ['slug'],
      });
      expect(conflicted?.outcome).toBe('unchanged');
      return probeKeyShare('bills', billId);
    });

    expect(probed).toBe('lock-not-available');
  });

  it('case 4 (A9): an insert-only conflict on a removable table (votes) also takes FOR NO KEY UPDATE', async () => {
    const sessionId = await createSession();
    const [inserted] = await upsertBySourceKey(testDatabase.db, votes, [voteRow(sessionId)], {
      managedColumns: [],
    });
    const voteId = inserted?.id ?? '';

    const probed = await withTransaction(testDatabase.db, async (transaction) => {
      const [conflicted] = await upsertBySourceKey(transaction, votes, [voteRow(sessionId)], {
        managedColumns: [],
      });
      expect(conflicted?.outcome).toBe('unchanged');
      return probeKeyShare('votes', voteId);
    });

    expect(inserted?.outcome).toBe('inserted');
    expect(probed).toBe('granted');
  });
});
