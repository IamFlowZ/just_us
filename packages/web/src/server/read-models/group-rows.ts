/** Groups rows by a key, keeping each group in input order. Pure. */
export function groupRowsBy<Row, Key>(
  rows: readonly Row[],
  keyOf: (row: Row) => Key,
): ReadonlyMap<Key, readonly Row[]> {
  const groups = new Map<Key, Row[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [row]);
    } else {
      group.push(row);
    }
  }
  return groups;
}

/**
 * Throws when a child row names a parent that is not among the roots: impossible, because every child
 * query filters by exactly those ids. Guards the assemblers against a mis-wired query.
 */
export function assertChildrenBelongToRoots<Key>(
  groups: ReadonlyMap<Key, unknown>,
  rootIds: ReadonlySet<Key>,
  childDescription: string,
): void {
  for (const parentId of groups.keys()) {
    if (!rootIds.has(parentId)) {
      throw new Error(
        `impossible: ${childDescription} row for parent ${String(parentId)}, which is not among the roots read`,
      );
    }
  }
}
