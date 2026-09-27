/**
 * Runtime introspection of Drizzle tables, typed on the non-generic `PgTable` so the generic
 * loaders can work with any table's columns by their TypeScript property keys.
 */
import { getTableColumns, getTableName } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { InvalidLoaderArgumentError } from '../errors.js';

/** A column paired with the TypeScript key it is declared under. */
export interface TableColumnEntry {
  /** The TypeScript property key, e.g. `sourceId`. */
  readonly key: string;
  readonly column: PgColumn;
}

/** Lists a table's columns with their TypeScript property keys, in declaration order. */
export function listTableColumns(table: PgTable): ReadonlyArray<TableColumnEntry> {
  return Object.entries(getTableColumns(table)).map(([key, column]) => ({ key, column }));
}

/** Finds a column instance's entry; a programmer error if the column is not in the table. */
export function findColumnEntry(table: PgTable, column: PgColumn): TableColumnEntry {
  const entry = listTableColumns(table).find((candidate) => candidate.column === column);
  if (entry === undefined) {
    throw new InvalidLoaderArgumentError(
      `Column "${column.name}" does not belong to table "${getTableName(table)}"`,
    );
  }
  return entry;
}

/** Finds the TypeScript property key of a column instance; a programmer error if it is not in the table. */
export function findColumnKey(table: PgTable, column: PgColumn): string {
  return findColumnEntry(table, column).key;
}

/** Reads a property from an insert row by its TypeScript key. */
export function readRowValue(row: object, key: string): unknown {
  return (row as Record<string, unknown>)[key];
}
