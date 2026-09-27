import { describe, expect, it } from 'vitest';
import { InvalidLoaderArgumentError } from '../errors.js';
import { sponsorships } from '../schema/legislation.js';
import { legislators } from '../schema/people.js';
import { votes } from '../schema/votes.js';
import {
  assertRowsCarryManagedColumns,
  assertRowsLeaveRemovedAtUnset,
  LOADER_OWNED_COLUMN_KEYS,
  managedColumnsFromPayload,
  resolveManagedColumns,
} from './managed-columns.js';

describe('LOADER_OWNED_COLUMN_KEYS', () => {
  it('names the surrogate key, the row timestamps, and the soft-delete mark', () => {
    expect(LOADER_OWNED_COLUMN_KEYS).toEqual(['id', 'createdAt', 'updatedAt', 'removedAt']);
  });
});

describe('managedColumnsFromPayload', () => {
  it('lists the keys that carry a value, counting null and skipping undefined', () => {
    const payload = {
      source: 'congress_gov',
      sourceId: 'B001',
      displayName: 'Member B001',
      email: null,
      party: undefined,
    };
    expect(managedColumnsFromPayload(payload)).toEqual([
      'source',
      'sourceId',
      'displayName',
      'email',
    ]);
  });

  it('never lists the loader-owned columns', () => {
    const payload = {
      id: '00000000-0000-0000-0000-000000000001',
      displayName: 'Member B001',
      createdAt: new Date(),
      updatedAt: new Date(),
      removedAt: null,
    };
    expect(managedColumnsFromPayload(payload)).toEqual(['displayName']);
  });

  it('drops the excluded keys', () => {
    const payload = { slug: 'member-b001', displayName: 'Member B001', party: 'Republican' };
    expect(managedColumnsFromPayload(payload, ['slug'])).toEqual(['displayName', 'party']);
  });
});

describe('resolveManagedColumns', () => {
  it('returns the managed columns in declaration order, without the natural key', () => {
    const resolved = resolveManagedColumns(
      legislators,
      ['party', 'sourceId', 'displayName', 'source', 'party'],
      ['source', 'sourceId'],
    );
    expect(resolved.map(({ key }) => key)).toEqual(['displayName', 'party']);
    expect(resolved.map(({ column }) => column.name)).toEqual(['display_name', 'party']);
  });

  it('rejects a key that is not a column of the table', () => {
    expect(() => resolveManagedColumns(legislators, ['nickname'], ['source', 'sourceId'])).toThrow(
      /"nickname" in managedColumns is not a column of "legislators"/,
    );
  });

  it.each(['id', 'createdAt', 'updatedAt'])('rejects the loader-owned column %s', (key) => {
    expect(() => resolveManagedColumns(legislators, [key], ['source', 'sourceId'])).toThrow(
      InvalidLoaderArgumentError,
    );
  });

  it.each(['id', 'createdAt', 'updatedAt', 'removedAt'])(
    'rejects the loader-owned column %s of a removable table as maintained by the loader',
    (key) => {
      expect(() => resolveManagedColumns(votes, [key], ['source', 'sourceId'])).toThrow(
        `"${key}" in managedColumns is maintained by the loader itself and cannot be managed`,
      );
    },
  );

  it('resolves to no columns (an insert-only call) when only the natural key is named', () => {
    expect(
      resolveManagedColumns(sponsorships, ['billId', 'sourceKey'], ['billId', 'sourceKey']),
    ).toEqual([]);
    expect(resolveManagedColumns(sponsorships, [], ['billId', 'sourceKey'])).toEqual([]);
  });
});

describe('assertRowsCarryManagedColumns', () => {
  const managed = resolveManagedColumns(legislators, ['email', 'party'], []);

  it('accepts rows that carry every managed column, null included', () => {
    expect(() =>
      assertRowsCarryManagedColumns(
        'legislators',
        [
          { email: 'a@example.org', party: null },
          { email: null, party: 'Independent' },
        ],
        managed,
      ),
    ).not.toThrow();
  });

  it('names the row and the column that has no value', () => {
    expect(() =>
      assertRowsCarryManagedColumns(
        'legislators',
        [
          { email: 'a@example.org', party: 'Republican' },
          { email: undefined, party: null },
        ],
        managed,
      ),
    ).toThrow(/Row 1 for "legislators" has no value for managed column "email"/);
  });
});

describe('assertRowsLeaveRemovedAtUnset', () => {
  it('accepts rows that leave removedAt out, or undefined (no value)', () => {
    expect(() =>
      assertRowsLeaveRemovedAtUnset('votes', [
        { sourceId: 'V1' },
        { sourceId: 'V2', removedAt: undefined },
      ]),
    ).not.toThrow();
  });

  it.each([
    ['a date', new Date('2026-09-01T00:00:00.000Z')],
    ['null', null],
  ])(
    'rejects a row that sets removedAt to %s, naming the row and the table',
    (_label, removedAt) => {
      expect(() =>
        assertRowsLeaveRemovedAtUnset('votes', [{ sourceId: 'V1' }, { sourceId: 'V2', removedAt }]),
      ).toThrow(
        'Row 1 for "votes" sets "removedAt", which the loaders maintain: leave it out (a row passed to a loader is live)',
      );
    },
  );

  it('throws InvalidLoaderArgumentError', () => {
    expect(() => assertRowsLeaveRemovedAtUnset('votes', [{ removedAt: null }])).toThrow(
      InvalidLoaderArgumentError,
    );
  });
});
