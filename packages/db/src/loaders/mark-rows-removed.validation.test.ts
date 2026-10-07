/**
 * M1-09 A7a and A7d: `markRowsRemoved` rejects `keepKeys` elements that are not non-empty strings
 * and scopes without a foreign-key column, before any statement. Every call gets an executor that
 * throws on first access, so a check that ran after a database call would fail with another error.
 */
import { describe, expect, it } from 'vitest';
import { InvalidLoaderArgumentError } from '../errors.js';
import { subscriberDistricts } from '../schema/subscribers.js';
import { votes } from '../schema/votes.js';
import { untouchableExecutor } from '../testing/untouchable-executor.js';
import { markRowsRemoved } from './mark-rows-removed.js';

/** A well-formed id; nothing is ever looked up. */
const SOME_ID = '00000000-0000-0000-0000-000000000001';
/** What the untouchable executor throws once validation has passed. */
const REACHED_THE_EXECUTOR = /was accessed before validation ran/;

/** The type says string; a list assembled at run time (or cast) can still carry anything. */
function assembledAtRunTime(keys: ReadonlyArray<unknown>): ReadonlyArray<string> {
  return keys as ReadonlyArray<string>;
}

describe('markRowsRemoved validates keepKeys (A7a)', () => {
  it.each([
    ['a null after a valid key', ['V1', null], 'keepKeys[1] for "votes" is null'],
    ['undefined', [undefined], 'keepKeys[0] for "votes" is undefined'],
    ['a number', [42], 'keepKeys[0] for "votes" is a number (42)'],
    ['an empty string', ['V1', 'V2', ''], 'keepKeys[2] for "votes" is an empty string'],
  ] as const)('rejects %s, naming the index', async (_label, keys, expectedStart) => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: votes.billId, value: SOME_ID }],
      keyColumn: votes.sourceId,
      keepKeys: assembledAtRunTime(keys),
    });

    await expect(marking).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(marking).rejects.toThrow(
      `${expectedStart}: every kept key must be a non-empty string`,
    );
  });

  it('accepts an empty list (every live row in scope is stale) and reaches the executor', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: votes.billId, value: SOME_ID }],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(REACHED_THE_EXECUTOR);
  });
});

describe('markRowsRemoved requires a foreign-key column in its scope (A7d)', () => {
  it('rejects a scope of votes.source alone, which would cover every bill of the source', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: votes.source, value: 'openstates' }],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(InvalidLoaderArgumentError);
    await expect(marking).rejects.toThrow(
      'markRowsRemoved on "votes" needs a scope condition on a foreign-key column (session_id, bill_id): without one the scope can cover every parent\'s rows',
    );
  });

  it('rejects a scope on the primary key alone: a key is not a parent', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: votes.id, value: SOME_ID }],
      keyColumn: votes.id,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(/needs a scope condition on a foreign-key column/);
  });

  it('passes validation with votes.sessionId beside votes.source, and reaches the executor', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [
        { column: votes.source, value: 'house_clerk' },
        { column: votes.sessionId, value: SOME_ID },
      ],
      keyColumn: votes.sourceId,
      keepKeys: ['V1'],
    });

    await expect(marking).rejects.toThrow(REACHED_THE_EXECUTOR);
    await expect(marking).rejects.not.toThrow(InvalidLoaderArgumentError);
  });

  it('passes validation with votes.billId alone, and reaches the executor', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: votes.billId, value: SOME_ID }],
      keyColumn: votes.sourceId,
      keepKeys: ['V1'],
    });

    await expect(marking).rejects.toThrow(REACHED_THE_EXECUTOR);
    await expect(marking).rejects.not.toThrow(InvalidLoaderArgumentError);
  });

  it('accepts a composite-key child scoped by its parent (subscriber_districts.subscriber_id)', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: subscriberDistricts,
      scope: [{ column: subscriberDistricts.subscriberId, value: SOME_ID }],
      keyColumn: subscriberDistricts.districtId,
      keepKeys: [SOME_ID],
    });

    await expect(marking).rejects.toThrow(REACHED_THE_EXECUTOR);
  });

  it('checks the scope values before the parent rule, so a null parent id names the value problem', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: votes.billId, value: null as unknown as string }],
      keyColumn: votes.sourceId,
      keepKeys: [],
    });

    await expect(marking).rejects.toThrow(
      'Scope condition on "votes"."bill_id" needs a value: null never matches with =',
    );
  });

  it('checks the parent rule before the keep keys', async () => {
    const marking = markRowsRemoved(untouchableExecutor(), {
      table: votes,
      scope: [{ column: votes.source, value: 'openstates' }],
      keyColumn: votes.sourceId,
      keepKeys: assembledAtRunTime([null]),
    });

    await expect(marking).rejects.toThrow(/needs a scope condition on a foreign-key column/);
  });
});
