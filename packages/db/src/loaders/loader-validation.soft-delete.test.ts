/**
 * The soft-delete arguments of the loaders (M1-10 design §5) fail fast with
 * `InvalidLoaderArgumentError`, before any statement: every call gets an executor that throws on
 * first access, so validation that moved after a database call would fail with another error.
 */
import { describe, expect, it } from 'vitest';
import { InvalidLoaderArgumentError } from '../errors.js';
import type { RemovableTable } from '../removable-table.js';
import { type BillVersionInsert, billVersions } from '../schema/legislation.js';
import { legislatorIdentifiers, type TermInsert, terms } from '../schema/people.js';
import { type VoteInsert, votes } from '../schema/votes.js';
import { untouchableExecutor } from '../testing/untouchable-executor.js';
import type { ManagedColumnKey } from './managed-columns.js';
import { type MarkRowsRemovedInput, markRowsRemoved } from './mark-rows-removed.js';
import { type ChildTable, replaceChildSet } from './replace-child-set.js';
import { upsertByNaturalKey } from './upsert-by-natural-key.js';
import { type SourceKeyFields, upsertBySourceKey } from './upsert-by-source-key.js';

/** A well-formed id; nothing is ever looked up. */
const SOME_ID = '00000000-0000-0000-0000-000000000001';

/** Values a row may not give `removedAt`: any value at all, null included. */
const REMOVED_AT_VALUES = [
  ['a date', new Date('2026-09-01T00:00:00.000Z')],
  ['null', null],
] as const;

const LOADER_MAINTAINS_REMOVED_AT =
  /Row 1 for "\w+" sets "removedAt", which the loaders maintain: leave it out \(a row passed to a loader is live\)/;
const REMOVED_AT_NOT_MANAGEABLE =
  '"removedAt" in managedColumns is maintained by the loader itself and cannot be managed';

function voteRow(sourceId: string): VoteInsert & SourceKeyFields {
  return {
    level: 'federal',
    chamber: 'senate',
    source: 'senate_gov',
    sourceId,
    sessionId: SOME_ID,
    votedOn: '2026-01-20',
    question: 'On Passage',
    result: 'Passed',
  };
}

function termRow(startOn: string): TermInsert {
  return { legislatorId: SOME_ID, districtId: SOME_ID, chamber: 'house', startOn };
}

function versionRow(sourceKey: string): BillVersionInsert {
  return { billId: SOME_ID, sourceKey, sequence: 1, name: `Version ${sourceKey}` };
}

/** `removedAt` smuggled into managedColumns, as a list built at runtime could. */
function withRemovedAt<TTable extends RemovableTable>(): ReadonlyArray<ManagedColumnKey<TTable>> {
  return ['removedAt'] as unknown as ReadonlyArray<ManagedColumnKey<TTable>>;
}

describe('the loaders reject a row that sets removedAt, before touching the executor', () => {
  it.each(REMOVED_AT_VALUES)(
    'upsertBySourceKey: removedAt set to %s',
    async (_label, removedAt) => {
      const upsert = upsertBySourceKey(
        untouchableExecutor(),
        votes,
        [voteRow('V1'), { ...voteRow('V2'), removedAt }],
        { managedColumns: ['question'] },
      );

      await expect(upsert).rejects.toThrow(InvalidLoaderArgumentError);
      await expect(upsert).rejects.toThrow(LOADER_MAINTAINS_REMOVED_AT);
    },
  );

  it.each(REMOVED_AT_VALUES)(
    'upsertByNaturalKey: removedAt set to %s',
    async (_label, removedAt) => {
      const upsert = upsertByNaturalKey(
        untouchableExecutor(),
        terms,
        [termRow('2025-01-03'), { ...termRow('2027-01-03'), removedAt }],
        {
          conflictTarget: [terms.legislatorId, terms.districtId, terms.startOn],
          managedColumns: [],
        },
      );

      await expect(upsert).rejects.toThrow(InvalidLoaderArgumentError);
      await expect(upsert).rejects.toThrow(LOADER_MAINTAINS_REMOVED_AT);
    },
  );

  it.each(REMOVED_AT_VALUES)('replaceChildSet: removedAt set to %s', async (_label, removedAt) => {
    const replacement = replaceChildSet(untouchableExecutor(), {
      table: billVersions,
      parentColumn: billVersions.billId,
      childKeyColumn: billVersions.sourceKey,
      parentId: SOME_ID,
      rows: [versionRow('ih'), { ...versionRow('eh'), removedAt }],
      managedColumns: ['name'],
    });

    await expect(replacement).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(replacement).rejects.toThrow(LOADER_MAINTAINS_REMOVED_AT);
  });
});

describe('the loaders reject removedAt in managedColumns, before touching the executor', () => {
  it('upsertBySourceKey', async () => {
    await expect(
      upsertBySourceKey(untouchableExecutor(), votes, [voteRow('V1')], {
        managedColumns: withRemovedAt<typeof votes>(),
      }),
    ).rejects.toThrow(REMOVED_AT_NOT_MANAGEABLE);
  });

  it('upsertByNaturalKey', async () => {
    await expect(
      upsertByNaturalKey(untouchableExecutor(), terms, [termRow('2025-01-03')], {
        conflictTarget: [terms.legislatorId, terms.districtId, terms.startOn],
        managedColumns: withRemovedAt<typeof terms>(),
      }),
    ).rejects.toThrow(REMOVED_AT_NOT_MANAGEABLE);
  });

  it('replaceChildSet', async () => {
    await expect(
      replaceChildSet(untouchableExecutor(), {
        table: billVersions,
        parentColumn: billVersions.billId,
        childKeyColumn: billVersions.sourceKey,
        parentId: SOME_ID,
        rows: [versionRow('ih')],
        managedColumns: withRemovedAt<typeof billVersions>(),
      }),
    ).rejects.toThrow(REMOVED_AT_NOT_MANAGEABLE);
  });
});

describe('replaceChildSet rejects a table without removed_at, before touching the executor', () => {
  it('legislator_identifiers, passed through a cast', async () => {
    // The type requires a removable table; a table passed through a cast could still lack it.
    const notRemovable = legislatorIdentifiers as unknown as ChildTable;

    const replacement = replaceChildSet(untouchableExecutor(), {
      table: notRemovable,
      parentColumn: legislatorIdentifiers.legislatorId,
      childKeyColumn: legislatorIdentifiers.scheme,
      parentId: SOME_ID,
      rows: [],
      managedColumns: [],
    });

    await expect(replacement).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(replacement).rejects.toThrow(
      '"legislator_identifiers" has no removed_at column, so its rows cannot be marked removed (design rule 6)',
    );
  });
});

describe('markRowsRemoved validates its arguments before touching the executor', () => {
  it('rejects a table without removed_at', async () => {
    // The type requires a removable table; a table passed through a cast could still lack it.
    const notRemovable = legislatorIdentifiers as unknown as RemovableTable;

    const marking = markRowsRemoved(untouchableExecutor(), {
      table: notRemovable,
      scope: [{ column: legislatorIdentifiers.legislatorId, value: SOME_ID }],
      keyColumn: legislatorIdentifiers.scheme,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(marking).rejects.toThrow(
      '"legislator_identifiers" has no removed_at column, so its rows cannot be marked removed (design rule 6)',
    );
  });

  it('rejects an empty scope, which would cover the whole table', async () => {
    const emptyScope = [] as unknown as MarkRowsRemovedInput<typeof votes>['scope'];

    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: emptyScope,
      keyColumn: votes.sourceId,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(marking).rejects.toThrow(
      'markRowsRemoved on "votes" needs at least one scope condition',
    );
  });

  it('rejects a scope column of another table', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: terms.legislatorId, value: SOME_ID }],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(marking).rejects.toThrow(
      'Column "legislator_id" does not belong to table "votes"',
    );
  });

  it('rejects a key column of another table', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: votes.billId, value: SOME_ID }],
      keyColumn: terms.id,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(marking).rejects.toThrow('Column "id" does not belong to table "votes"');
  });

  it.each([null, undefined])(
    'rejects a scope value of %s: it never matches with =',
    async (value) => {
      // The type excludes null and undefined; a scope assembled at runtime could still carry them.
      const missingValue = value as unknown as string;

      const marking = markRowsRemoved(untouchableExecutor(), {
        table: votes,
        scope: [
          { column: votes.source, value: 'openstates' },
          { column: votes.billId, value: missingValue },
        ],
        keyColumn: votes.sourceId,
        keepKeys: [],
      });

      await expect(marking).rejects.toThrow(InvalidLoaderArgumentError);
      await expect(marking).rejects.toThrow(
        'Scope condition on "votes"."bill_id" needs a value: null never matches with =',
      );
    },
  );
});
