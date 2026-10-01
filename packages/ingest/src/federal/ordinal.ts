/** English ordinals for congress numbers ('119th', '121st'). Pure. */

const TEEN_MINIMUM = 11;
const TEEN_MAXIMUM = 13;

/** 1 → '1st', 2 → '2nd', 3 → '3rd', 11 → '11th', 119 → '119th', 121 → '121st', 122 → '122nd'. */
export function formatOrdinal(value: number): string {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`formatOrdinal expects a non-negative integer, got ${value}`);
  }
  const lastTwoDigits = value % 100;
  if (lastTwoDigits >= TEEN_MINIMUM && lastTwoDigits <= TEEN_MAXIMUM) {
    return `${value}th`;
  }
  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}
