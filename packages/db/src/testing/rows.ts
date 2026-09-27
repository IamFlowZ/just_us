/** Unwraps a `returning()` result that must hold exactly one row; throws with context otherwise. */
export function singleRow<T>(rows: ReadonlyArray<T>, context: string): T {
  const [row] = rows;
  if (row === undefined || rows.length !== 1) {
    throw new Error(`${context}: expected exactly one row, got ${rows.length}`);
  }
  return row;
}
