/** English ordinals for Congress numbers in text: 119 → '119th', 121 → '121st', 111 → '111th'. */

const TEENS_MIN = 11;
const TEENS_MAX = 13;
const ORDINAL_SUFFIXES: Readonly<Record<number, string>> = { 1: 'st', 2: 'nd', 3: 'rd' };

/** '1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '101st', '111th', '120th', '122nd'. */
export function formatOrdinal(value: number): string {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`formatOrdinal expects a non-negative integer, got ${value}`);
  }
  const lastTwoDigits = value % 100;
  if (lastTwoDigits >= TEENS_MIN && lastTwoDigits <= TEENS_MAX) {
    return `${value}th`;
  }
  return `${value}${ORDINAL_SUFFIXES[value % 10] ?? 'th'}`;
}
