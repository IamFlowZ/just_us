import { is, SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { bills, billVersions, sponsorships } from '../schema/legislation.js';
import { districts, legislatorIdentifiers, legislators } from '../schema/people.js';
import { summaries } from '../schema/summaries.js';
import { buildConflictUpdate, selectInsertOnlyPlaceholder } from './conflict-update.js';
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
    // sponsorships is removable, so the write also clears removed_at (design rule 6).
    expect(Object.keys(buildConflictUpdate(sponsorships, managed, childKey).set)).toEqual([
      'role',
      'removedAt',
    ]);
    const identifierKey = columnEntries(legislatorIdentifiers, ['legislatorId', 'scheme']);
    const identifierManaged = resolveManagedColumns(
      legislatorIdentifiers,
      ['value'],
      ['legislatorId', 'scheme'],
    );
    expect(
      Object.keys(buildConflictUpdate(legislatorIdentifiers, identifierManaged, identifierKey).set),
    ).toEqual(['value']);
  });

  it('is insert-only without managed columns: a placeholder assignment that never runs', () => {
    const { set, setWhere } = buildConflictUpdate(legislators, [], sourceKey);

    // updated_at is in no unique constraint, so the conflicting row is locked FOR NO KEY UPDATE
    // (M1-09 A1); the self-assignment would keep the stored value even if the WHERE ever ran.
    expect(Object.keys(set)).toEqual(['updatedAt']);
    expect(renderAssignment(set, 'updatedAt')).toBe('"legislators"."updated_at"');
    expect(render(setWhere)).toBe('false');
  });

  it('never assigns a conflict-target column in insert-only mode on a source-keyed table', () => {
    const { set } = buildConflictUpdate(legislators, [], sourceKey);

    expect(Object.keys(set)).not.toContain('source');
    expect(Object.keys(set)).not.toContain('sourceId');
  });

  it('falls back to the first non-key column on a table without updated_at (summaries → headline)', () => {
    const { set, setWhere } = buildConflictUpdate(summaries, [], columnEntries(summaries, ['id']));

    // generator is a key column since M2-11 (summaries_official_idx), so headline comes first.
    expect(Object.keys(set)).toEqual(['headline']);
    expect(renderAssignment(set, 'headline')).toBe('"summaries"."headline"');
    expect(render(setWhere)).toBe('false');
  });

  it('assigns the first conflict-target column only on a table whose every column is a key column', () => {
    const identifierKey = columnEntries(legislatorIdentifiers, ['legislatorId', 'scheme']);
    const { set, setWhere } = buildConflictUpdate(legislatorIdentifiers, [], identifierKey);

    expect(Object.keys(set)).toEqual(['legislatorId']);
    expect(renderAssignment(set, 'legislatorId')).toBe('"legislator_identifiers"."legislator_id"');
    expect(render(setWhere)).toBe('false');
  });
});

describe('selectInsertOnlyPlaceholder (M1-09 A1)', () => {
  it('prefers updated_at, a non-key column every source-keyed table has', () => {
    expect(
      selectInsertOnlyPlaceholder(bills, columnEntries(bills, ['source', 'sourceId'])).key,
    ).toBe('updatedAt');
    expect(
      selectInsertOnlyPlaceholder(districts, columnEntries(districts, ['code', 'cycle'])).key,
    ).toBe('updatedAt');
  });

  it('takes the first column outside every key on a table without updated_at', () => {
    expect(selectInsertOnlyPlaceholder(summaries, columnEntries(summaries, ['id'])).key).toBe(
      'headline',
    );
  });

  it('takes the first conflict-target column when every column is a key column', () => {
    expect(
      selectInsertOnlyPlaceholder(
        legislatorIdentifiers,
        columnEntries(legislatorIdentifiers, ['scheme', 'value']),
      ).key,
    ).toBe('scheme');
  });
});

describe('buildConflictUpdate on a removable table (design rule 6)', () => {
  const versionKey = columnEntries(billVersions, ['billId', 'sourceKey']);
  const sponsorshipKey = columnEntries(sponsorships, ['billId', 'sourceKey']);

  it('restores on every write: removed_at = null beside the managed columns and the stamp', () => {
    const managed = resolveManagedColumns(billVersions, ['name'], ['billId', 'sourceKey']);
    const { set } = buildConflictUpdate(billVersions, managed, versionKey);

    expect(Object.keys(set)).toEqual(['name', 'removedAt', 'updatedAt']);
    expect(renderAssignment(set, 'name')).toBe('excluded."name"');
    expect(renderAssignment(set, 'removedAt')).toBe('null');
    expect(renderAssignment(set, 'updatedAt')).toBe('now()');
  });

  it('writes when a managed column differs or the stored row is removed', () => {
    const managed = resolveManagedColumns(
      billVersions,
      ['name', 'sequence'],
      ['billId', 'sourceKey'],
    );
    const { setWhere } = buildConflictUpdate(billVersions, managed, versionKey);

    expect(render(setWhere)).toBe(
      '("bill_versions"."sequence", "bill_versions"."name") is distinct from (excluded."sequence", excluded."name") or "bill_versions"."removed_at" is not null',
    );
  });

  it('insert-only: restores a removed row and writes nothing else, with no placeholder', () => {
    const { set, setWhere } = buildConflictUpdate(billVersions, [], versionKey);

    expect(Object.keys(set)).toEqual(['removedAt', 'updatedAt']);
    expect(renderAssignment(set, 'removedAt')).toBe('null');
    expect(render(setWhere)).toBe('"bill_versions"."removed_at" is not null');
  });

  it('insert-only on a table without updated_at assigns only removed_at', () => {
    const { set, setWhere } = buildConflictUpdate(sponsorships, [], sponsorshipKey);

    expect(Object.keys(set)).toEqual(['removedAt']);
    expect(render(setWhere)).toBe('"sponsorships"."removed_at" is not null');
  });
});
