/**
 * Round 2 (delta): the loader contract promises every `managedColumns` violation "fails fast ...
 * before any statement". Round 1 tested that promise by calling the internal `resolveManagedColumns`
 * helper directly. This file attacks the *public* surface instead: it drives the three exported
 * loaders (`upsertBySourceKey`, `replaceChildSet`, `upsertByNaturalKey`) with an executor stub that
 * throws on first access, so a regression that moved validation after the first database call would
 * fail here with a different error than `InvalidLoaderArgumentError`.
 */
import { describe, expect, it } from 'vitest';
import type { DatabaseExecutor } from '../client.js';
import { InvalidLoaderArgumentError } from '../errors.js';
import { billVersions, legislativeSessions } from '../schema/legislation.js';
import { legislators } from '../schema/people.js';
import { replaceChildSet } from './replace-child-set.js';
import { upsertByNaturalKey } from './upsert-by-natural-key.js';
import { upsertBySourceKey } from './upsert-by-source-key.js';

/** Throws on any property access, proving a loader never touches the executor before validating. */
function untouchableExecutor(): DatabaseExecutor {
  return new Proxy(
    {},
    {
      get(_target, property): never {
        throw new Error(
          `executor.${String(property)} was accessed before managedColumns validation ran`,
        );
      },
    },
  ) as DatabaseExecutor;
}

const UNKNOWN_COLUMN_KEY = 'notAColumnOfThisTable';
const LOADER_OWNED_COLUMN_KEYS = ['id', 'createdAt', 'updatedAt'] as const;

describe('upsertBySourceKey validates managedColumns before touching the executor', () => {
  it('rejects an unknown column', async () => {
    await expect(
      upsertBySourceKey(untouchableExecutor(), legislators, [], {
        managedColumns: [UNKNOWN_COLUMN_KEY] as unknown as never[],
      }),
    ).rejects.toThrow(InvalidLoaderArgumentError);
  });

  it.each(LOADER_OWNED_COLUMN_KEYS)('rejects the loader-owned column %s', async (key) => {
    await expect(
      upsertBySourceKey(untouchableExecutor(), legislators, [], {
        managedColumns: [key] as unknown as never[],
      }),
    ).rejects.toThrow(InvalidLoaderArgumentError);
  });
});

describe('replaceChildSet validates managedColumns before touching the executor', () => {
  it('rejects an unknown column', async () => {
    await expect(
      replaceChildSet(untouchableExecutor(), {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: '00000000-0000-0000-0000-000000000000',
        rows: [],
        managedColumns: [UNKNOWN_COLUMN_KEY] as unknown as never[],
      }),
    ).rejects.toThrow(InvalidLoaderArgumentError);
  });

  it.each(LOADER_OWNED_COLUMN_KEYS)('rejects the loader-owned column %s', async (key) => {
    await expect(
      replaceChildSet(untouchableExecutor(), {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: '00000000-0000-0000-0000-000000000000',
        rows: [],
        managedColumns: [key] as unknown as never[],
      }),
    ).rejects.toThrow(InvalidLoaderArgumentError);
  });
});

describe('upsertByNaturalKey validates managedColumns before touching the executor', () => {
  it('rejects an unknown column', async () => {
    await expect(
      upsertByNaturalKey(untouchableExecutor(), legislativeSessions, [], {
        conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
        managedColumns: [UNKNOWN_COLUMN_KEY] as unknown as never[],
      }),
    ).rejects.toThrow(InvalidLoaderArgumentError);
  });

  it.each(LOADER_OWNED_COLUMN_KEYS)('rejects the loader-owned column %s', async (key) => {
    await expect(
      upsertByNaturalKey(untouchableExecutor(), legislativeSessions, [], {
        conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
        managedColumns: [key] as unknown as never[],
      }),
    ).rejects.toThrow(InvalidLoaderArgumentError);
  });
});
