import { is, SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { sponsorships } from '../schema/legislation.js';
import { legislators } from '../schema/people.js';
import { buildConflictUpdate } from './conflict-update.js';
import { resolveManagedColumns } from './managed-columns.js';
import { listTableColumns, type TableColumnEntry } from './table-columns.js';

const dialect = new PgDialect();

function render(value: unknown): string {
  if (!is(value, SQL)) {
    throw new Error('expected SQL');
  }
  return dialect.sqlToQuery(value).sql;
}

function renderAssignment(assignments: object, key: string): string {
  return render(Object.getOwnPropertyDescriptor(assignments, key)?.value);
}

function columnEntries(
  table: Parameters<typeof listTableColumns>[0],
  keys: ReadonlyArray<string>,
): readonly [TableColumnEntry, ...TableColumnEntry[]] {
  const [first, ...rest] = keys.map((key) => {
    const entry = listTableColumns(table).find((candidate) => candidate.key === key);
    if (entry === undefined) {
      throw new Error(`no column ${key}`);
    }
    return entry;
  });
  if (first === undefined) {
    throw new Error('no keys');
  }
  return [first, ...rest];
}

describe('buildConflictUpdate', () => {
  const sourceKey = columnEntries(legislators, ['source', 'sourceId']);

  it('assigns only the managed columns from excluded and stamps updated_at', () => {
    const managed = resolveManagedColumns(legislators, ['party', 'email'], ['source', 'sourceId']);
    const { set } = buildConflictUpdate(legislators, managed, sourceKey);

    expect(Object.keys(set)).toEqual(['party', 'email', 'updatedAt']);
    expect(renderAssignment(set, 'party')).toBe('excluded."party"');
    expect(renderAssignment(set, 'updatedAt')).toBe('now()');
  });

  it('writes only when a managed column is distinct from the stored value', () => {
    const managed = resolveManagedColumns(legislators, ['party', 'email'], ['source', 'sourceId']);
    const { setWhere } = buildConflictUpdate(legislators, managed, sourceKey);

    expect(render(setWhere)).toBe(
      '("legislators"."party", "legislators"."email") is distinct from (excluded."party", excluded."email")',
    );
  });

  it('does not stamp a table without updated_at', () => {
    const managed = resolveManagedColumns(sponsorships, ['role'], ['billId', 'sourceKey']);
    const childKey = columnEntries(sponsorships, ['billId', 'sourceKey']);
    expect(Object.keys(buildConflictUpdate(sponsorships, managed, childKey).set)).toEqual(['role']);
  });

  it('is insert-only without managed columns: a placeholder assignment that never runs', () => {
    const { set, setWhere } = buildConflictUpdate(legislators, [], sourceKey);

    expect(Object.keys(set)).toEqual(['source']);
    expect(renderAssignment(set, 'source')).toBe('excluded."source"');
    expect(render(setWhere)).toBe('false');
  });
});
