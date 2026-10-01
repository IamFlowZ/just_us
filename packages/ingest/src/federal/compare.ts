/** Deterministic ordering helpers. Pure. */

/** Orders two strings by UTF-16 code unit: independent of locale, unlike `localeCompare`. */
export function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}
