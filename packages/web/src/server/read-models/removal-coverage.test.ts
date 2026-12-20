import { readFileSync } from 'node:fs';
import { listRemovableTables, listTablesWithAccess } from '@just-us/db';
import { getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { REMOVAL_FILTERED_TABLES } from './removal-coverage.js';

describe('REMOVAL_FILTERED_TABLES', () => {
  it('names exactly the public tables that have removed_at', () => {
    const publicTables = new Set<string>(listTablesWithAccess('public'));
    const publicRemovable = listRemovableTables()
      .map((table) => getTableName(table))
      .filter((name) => publicTables.has(name))
      .toSorted();
    expect(Object.keys(REMOVAL_FILTERED_TABLES).toSorted()).toEqual(publicRemovable);
  });

  it('points every table at an existing integration test case that removes a row of it', () => {
    for (const [table, coverage] of Object.entries(REMOVAL_FILTERED_TABLES)) {
      const source = readFileSync(new URL(coverage.removalTest.file, import.meta.url), 'utf8');
      expect(source, `${table}: ${coverage.removalTest.testName}`).toContain(
        `'${coverage.removalTest.testName}'`,
      );
      expect(coverage.filteredIn.length).toBeGreaterThan(0);
    }
  });
});
