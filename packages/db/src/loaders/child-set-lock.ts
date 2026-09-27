/**
 * The lock that makes concurrent `replaceChildSet` calls for the same parent run one after the
 * other (see its Concurrency note for why sorting rows is not enough there).
 */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { DatabaseExecutor } from '../client.js';

/**
 * First key of every child-set lock. `pg_advisory_xact_lock(integer, integer)` locks a pair of
 * 32-bit keys, a key space Postgres keeps apart from the single-bigint keys the migration,
 * test-database, and ingest locks use. "JU" plus this card's number, like M1-04's ingest lock key.
 */
export const CHILD_SET_ADVISORY_LOCK_NAMESPACE = 0x4a55_0102;

/** Any stable hash would do; every process must derive the same key for the same parent. */
const CHILD_SET_LOCK_KEY_HASH_ALGORITHM = 'sha256';

/**
 * The lock's second key: the first 32 bits, as a signed integer, of a hash of the child table and
 * parent id (JSON-encoded as a pair, so no two pairs share an input). Two parents may share a key;
 * that only makes their replacements wait for each other.
 */
export function computeChildSetLockKey(tableName: string, parentId: string): number {
  return createHash(CHILD_SET_LOCK_KEY_HASH_ALGORITHM)
    .update(JSON.stringify([tableName, parentId]))
    .digest()
    .readInt32BE(0);
}

/**
 * Takes the transaction-scoped advisory lock on `tableName`'s children of `parentId`, waiting while
 * another transaction holds it. Postgres releases it when the transaction ends; there is no unlock.
 */
export async function lockChildSet(
  transaction: DatabaseExecutor,
  tableName: string,
  parentId: string,
): Promise<void> {
  const lockKey = computeChildSetLockKey(tableName, parentId);
  await transaction.execute(
    sql`select pg_advisory_xact_lock(${CHILD_SET_ADVISORY_LOCK_NAMESPACE}, ${lockKey})`,
  );
}
