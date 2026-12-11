/**
 * An observed rate as a percentage with three decimals, computed in exact integer arithmetic
 * (M1-13 AC5d). Pure.
 */

/** How a displayed percentage is rounded. */
export const PERCENT_ROUNDINGS = ['nearest', 'up'] as const;
/** One of {@link PERCENT_ROUNDINGS}. */
export type PercentRounding = (typeof PERCENT_ROUNDINGS)[number];

/** Thousandths of a percent per unit ratio: 100 (percent) × 1,000 (three decimals). */
const THOUSANDTHS_OF_A_PERCENT = 100_000n;
const THOUSANDTHS_PER_PERCENT = 1_000n;
const DECIMALS = 3;

function assertCount(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer, got ${value}`);
  }
}

/**
 * numerator / denominator as a percentage with three decimals, computed in integer thousandths of a
 * percent (numerator × 100,000 / denominator) so no binary fraction leaks in. 'up' takes the ceiling,
 * so a rate above its bar always prints above it (5,004 of 1,000,000 → '0.501%', never '0.500%');
 * 'nearest' rounds half up (50 of 10,000 → '0.500%'). A zero denominator prints '0.000%'.
 * @throws RangeError for a negative or non-integer count.
 */
export function formatRatioAsPercent(
  numerator: number,
  denominator: number,
  rounding: PercentRounding,
): string {
  assertCount('numerator', numerator);
  assertCount('denominator', denominator);
  if (denominator === 0) {
    return `0.${'0'.repeat(DECIMALS)}%`;
  }
  const scaled = BigInt(numerator) * THOUSANDTHS_OF_A_PERCENT;
  const divisor = BigInt(denominator);
  const quotient = scaled / divisor;
  const remainder = scaled % divisor;
  const roundsUp = rounding === 'up' ? remainder > 0n : remainder * 2n >= divisor;
  const thousandths = roundsUp ? quotient + 1n : quotient;
  const whole = thousandths / THOUSANDTHS_PER_PERCENT;
  const fraction = (thousandths % THOUSANDTHS_PER_PERCENT).toString().padStart(DECIMALS, '0');
  return `${whole}.${fraction}%`;
}
