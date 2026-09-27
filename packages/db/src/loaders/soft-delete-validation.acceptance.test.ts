/**
 * M1-10 acceptance (independent of the implementer's tests): the error taxonomy in
 * docs/design/M1-10-soft-deletes.md §5, exercised with `untouchableExecutor` so a check that ran
 * after a statement had already fired would be caught immediately (the proxy throws on the loader's
 * first property access, e.g. `.transaction(`). These are the "attack list" cases: arguments built
 * through a cast to bypass what the type system already forbids at compile time.
 *
 * Deliberately uses different tables and columns than the implementer's own
 * `loader-validation.soft-delete.test.ts` (sponsorships/bill_actions/subscriberDistricts/
 * legislativeSessions here, rather than votes/terms/billVersions there) so this file cannot pass
 * merely by repeating the same fixture the implementation was written against.
 */
import { describe, expect, it } from 'vitest';
import { InvalidLoaderArgumentError } from '../errors.js';
import type { RemovableTable } from '../removable-table.js';
import {
  type BillActionInsert,
  billActions,
  bills,
  legislativeSessions,
  type SponsorshipInsert,
  sponsorships,
} from '../schema/legislation.js';
import { legislatorIdentifiers, type TermInsert, terms } from '../schema/people.js';
import { type SubscriberDistrictInsert, subscriberDistricts } from '../schema/subscribers.js';
import { type VoteInsert, votes } from '../schema/votes.js';
import { untouchableExecutor } from '../testing/untouchable-executor.js';
import type { ManagedColumnKey } from './managed-columns.js';
import { type MarkRowsRemovedInput, markRowsRemoved } from './mark-rows-removed.js';
import { type ChildTable, replaceChildSet } from './replace-child-set.js';
import { upsertByNaturalKey } from './upsert-by-natural-key.js';
import { type SourceKeyFields, upsertBySourceKey } from './upsert-by-source-key.js';

/** A well-formed id; nothing is ever looked up because validation must fail before any query runs. */
const PLACEHOLDER_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
/** A second, distinct well-formed id, so a two-row batch never collides on its natural key. */
const OTHER_PLACEHOLDER_ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

/** Smuggles `removedAt` into `managedColumns` the way a list built from untyped data at runtime could. */
function bypassManagedColumnTypeCheck<TTable extends RemovableTable>(): ReadonlyArray<
  ManagedColumnKey<TTable>
> {
  return ['removedAt'] as unknown as ReadonlyArray<ManagedColumnKey<TTable>>;
}

function billActionRow(sourceKey: string): BillActionInsert {
  return {
    billId: PLACEHOLDER_ID,
    sequence: 1,
    actedOn: '2026-01-01',
    description: 'Referred to committee',
    sourceKey,
  };
}

function sponsorshipRow(sourceKey: string): SponsorshipInsert {
  return {
    billId: PLACEHOLDER_ID,
    sourceKey,
    legislatorId: null,
    sponsorName: 'A Sponsor',
    role: 'cosponsor',
    isPrimary: false,
    chamber: null,
    sponsoredOn: null,
    withdrawnOn: null,
    isOriginalCosponsor: null,
  };
}

function subscriberDistrictRow(districtId: string = PLACEHOLDER_ID): SubscriberDistrictInsert {
  return { subscriberId: PLACEHOLDER_ID, districtId };
}

function voteRow(sourceId: string): VoteInsert & SourceKeyFields {
  return {
    level: 'federal',
    chamber: 'senate',
    source: 'senate_gov',
    sourceId,
    sessionId: PLACEHOLDER_ID,
    votedOn: '2026-01-20',
    question: 'On the Cloture Motion',
    result: 'Agreed to',
  };
}

describe('every loader rejects a row that sets removedAt, before touching the executor (design §5)', () => {
  it.each([
    ['a Date', new Date('2026-01-01T00:00:00.000Z')],
    ['null', null],
  ] as const)('replaceChildSet on bill_actions: removedAt is %s', async (_label, removedAt) => {
    const replacement = replaceChildSet(untouchableExecutor(), {
      table: billActions,
      parentColumn: billActions.billId,
      childKeyColumn: billActions.sourceKey,
      parentId: PLACEHOLDER_ID,
      rows: [billActionRow('A1'), { ...billActionRow('A2'), removedAt }],
      managedColumns: ['description'],
    });

    await expect(replacement).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(replacement).rejects.toThrow(/Row 1 for "bill_actions" sets "removedAt"/);
  });

  it.each([
    ['a Date', new Date('2026-01-01T00:00:00.000Z')],
    ['null', null],
  ] as const)(
    'upsertByNaturalKey on subscriber_districts: removedAt is %s',
    async (_label, removedAt) => {
      const upsert = upsertByNaturalKey(
        untouchableExecutor(),
        subscriberDistricts,
        [subscriberDistrictRow(), { ...subscriberDistrictRow(OTHER_PLACEHOLDER_ID), removedAt }],
        {
          conflictTarget: [subscriberDistricts.subscriberId, subscriberDistricts.districtId],
          managedColumns: [],
        },
      );

      await expect(upsert).rejects.toThrow(InvalidLoaderArgumentError);
      await expect(upsert).rejects.toThrow(/sets "removedAt", which the loaders maintain/);
    },
  );

  it.each([
    ['a Date', new Date('2026-01-01T00:00:00.000Z')],
    ['null', null],
  ] as const)('upsertBySourceKey on votes: removedAt is %s', async (_label, removedAt) => {
    const upsert = upsertBySourceKey(
      untouchableExecutor(),
      votes,
      [voteRow('V1'), { ...voteRow('V2'), removedAt }],
      { managedColumns: ['question'] },
    );

    await expect(upsert).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(upsert).rejects.toThrow(/Row 1 for "votes" sets "removedAt"/);
  });

  it('rejects removedAt even on a table that has no such column at all (a bad cast can still smuggle the key in)', async () => {
    // legislative_sessions is not removable; the check is unconditional on the row shape, not gated
    // on isRemovableTable(table), so a row carrying the key must still be rejected.
    type SessionRowWithSmuggledRemovedAt = (typeof legislativeSessions)['$inferInsert'] & {
      removedAt?: Date | null;
    };
    const smuggled: SessionRowWithSmuggledRemovedAt = {
      level: 'state',
      identifier: '2027',
      name: '2027 Regular Session',
      removedAt: null,
    };

    const upsert = upsertByNaturalKey(untouchableExecutor(), legislativeSessions, [smuggled], {
      conflictTarget: [legislativeSessions.level, legislativeSessions.identifier],
      managedColumns: ['name'],
    });

    await expect(upsert).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(upsert).rejects.toThrow(/sets "removedAt"/);
  });
});

describe('every loader rejects removedAt in managedColumns, before touching the executor (design §5)', () => {
  const REMOVED_AT_NOT_MANAGEABLE =
    '"removedAt" in managedColumns is maintained by the loader itself and cannot be managed';

  it('replaceChildSet on sponsorships', async () => {
    await expect(
      replaceChildSet(untouchableExecutor(), {
        table: sponsorships,
        parentColumn: sponsorships.billId,
        childKeyColumn: sponsorships.sourceKey,
        parentId: PLACEHOLDER_ID,
        rows: [sponsorshipRow('S1')],
        managedColumns: bypassManagedColumnTypeCheck<typeof sponsorships>(),
      }),
    ).rejects.toThrow(REMOVED_AT_NOT_MANAGEABLE);
  });

  it('upsertByNaturalKey on subscriber_districts', async () => {
    await expect(
      upsertByNaturalKey(untouchableExecutor(), subscriberDistricts, [subscriberDistrictRow()], {
        conflictTarget: [subscriberDistricts.subscriberId, subscriberDistricts.districtId],
        managedColumns: bypassManagedColumnTypeCheck<typeof subscriberDistricts>(),
      }),
    ).rejects.toThrow(REMOVED_AT_NOT_MANAGEABLE);
  });

  it('upsertBySourceKey on votes', async () => {
    await expect(
      upsertBySourceKey(untouchableExecutor(), votes, [voteRow('V1')], {
        managedColumns: bypassManagedColumnTypeCheck<typeof votes>(),
      }),
    ).rejects.toThrow(REMOVED_AT_NOT_MANAGEABLE);
  });
});

describe('replaceChildSet and markRowsRemoved refuse a table without removed_at (design §5)', () => {
  it('replaceChildSet: bills, passed through a cast (has an id, but is not removable)', async () => {
    const notRemovable = bills as unknown as ChildTable;

    const replacement = replaceChildSet(untouchableExecutor(), {
      table: notRemovable,
      parentColumn: bills.sessionId,
      childKeyColumn: bills.sourceId,
      parentId: PLACEHOLDER_ID,
      rows: [],
      managedColumns: [],
    });

    await expect(replacement).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(replacement).rejects.toThrow('"bills" has no removed_at column');
  });

  it("replaceChildSet: legislator_identifiers by name — the design's own worked exclusion (§1.1, open question 1)", async () => {
    const notRemovable = legislatorIdentifiers as unknown as ChildTable;

    const replacement = replaceChildSet(untouchableExecutor(), {
      table: notRemovable,
      parentColumn: legislatorIdentifiers.legislatorId,
      childKeyColumn: legislatorIdentifiers.scheme,
      parentId: PLACEHOLDER_ID,
      rows: [],
      managedColumns: [],
    });

    await expect(replacement).rejects.toThrow(
      '"legislator_identifiers" has no removed_at column, so its rows cannot be marked removed (design rule 6)',
    );
  });

  it('markRowsRemoved: legislative_sessions, passed through a cast', async () => {
    const notRemovable = legislativeSessions as unknown as RemovableTable;

    const marking = markRowsRemoved(untouchableExecutor(), {
      table: notRemovable,
      scope: [{ column: legislativeSessions.level, value: 'state' }],
      keyColumn: legislativeSessions.identifier,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow('"legislative_sessions" has no removed_at column');
  });
});

describe('markRowsRemoved validates scope and key arguments before touching the executor (design §3.6, §5)', () => {
  it('rejects an empty scope, which would otherwise cover the entire table', async () => {
    const emptyScope = [] as unknown as MarkRowsRemovedInput<typeof terms>['scope'];

    const marking = markRowsRemoved(untouchableExecutor(), {
      table: terms,
      scope: emptyScope,
      keyColumn: terms.id,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(
      'markRowsRemoved on "terms" needs at least one scope condition',
    );
  });

  it('rejects a scope column that belongs to a different table than the one being marked', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: terms,
      scope: [{ column: sponsorships.billId, value: PLACEHOLDER_ID }],
      keyColumn: terms.id,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow('Column "bill_id" does not belong to table "terms"');
  });

  it('rejects a key column that belongs to a different table than the one being marked', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: terms,
      scope: [{ column: terms.legislatorId, value: PLACEHOLDER_ID }],
      keyColumn: sponsorships.sourceKey,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow('Column "source_key" does not belong to table "terms"');
  });

  it.each([null, undefined])(
    'rejects a scope value of %s: null never matches with =',
    async (value) => {
      const missingValue = value as unknown as string;

      const marking = markRowsRemoved(untouchableExecutor(), {
        table: subscriberDistricts,
        scope: [
          { column: subscriberDistricts.subscriberId, value: PLACEHOLDER_ID },
          { column: subscriberDistricts.districtId, value: missingValue },
        ],
        keyColumn: subscriberDistricts.districtId,
        keepKeys: [],
      });

      await expect(marking).rejects.toThrow(
        'Scope condition on "subscriber_districts"."district_id" needs a value: null never matches with =',
      );
    },
  );

  it('validates the scope before the key column: a bad scope column is reported even when the key column is also bad', async () => {
    // Order isn't part of the acceptance criteria, but the fail-fast contract ("before any
    // statement") only holds meaning if *some* deterministic check runs first; this pins today's
    // order against `untouchableExecutor` so a refactor that reorders checks is a visible diff here.
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: terms,
      scope: [{ column: sponsorships.billId, value: PLACEHOLDER_ID }],
      keyColumn: sponsorships.sourceKey,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow('Column "bill_id" does not belong to table "terms"');
  });
});

// Type-level proof (compiled, never executed): a term or subscriber-district row cannot list
// removedAt in managedColumns without a cast, because ManagedColumnKey excludes loader-owned keys.
function typeLevelProofRemovedAtIsUnmanageable(): void {
  const termManaged: ReadonlyArray<ManagedColumnKey<typeof terms>> = ['party', 'endOn'];
  const subscriberDistrictManaged: ReadonlyArray<ManagedColumnKey<typeof subscriberDistricts>> = [];
  void termManaged;
  void subscriberDistrictManaged;
  // @ts-expect-error removedAt is loader-owned and must not be assignable into ManagedColumnKey<T>.
  const attempted: ManagedColumnKey<typeof terms> = 'removedAt';
  void attempted;
  const term: TermInsert = {
    legislatorId: PLACEHOLDER_ID,
    districtId: PLACEHOLDER_ID,
    chamber: 'house',
    startOn: '2025-01-03',
  };
  void term;
}
void typeLevelProofRemovedAtIsUnmanageable;
