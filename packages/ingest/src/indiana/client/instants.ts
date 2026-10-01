/**
 * Timestamps as Open States writes them: ISO-8601 with or without an offset, with up to
 * microsecond precision (`2026-02-27T19:43:22.123456+00:00`). Naive values are UTC (the API
 * serialises Django `auto_now` values in UTC; the bulk README's `Generated At` is naive UTC).
 */
import { err, ok, type Result } from '@just-us/shared';

const OPENSTATES_INSTANT_PATTERN =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
const MILLISECOND_DIGITS = 3;
const COMPACT_OFFSET_LENGTH = 5; // '+0500'
const HOURS_ONLY_OFFSET_LENGTH = 3; // '+05'

function normalizeOffset(zone: string | undefined): string {
  if (zone === undefined || zone.toUpperCase() === 'Z') {
    return 'Z';
  }
  if (zone.length === HOURS_ONLY_OFFSET_LENGTH) {
    return `${zone}:00`;
  }
  if (zone.length === COMPACT_OFFSET_LENGTH) {
    return `${zone.slice(0, HOURS_ONLY_OFFSET_LENGTH)}:${zone.slice(HOURS_ONLY_OFFSET_LENGTH)}`;
  }
  return zone;
}

/**
 * `'2026-02-27T19:43:22.123456+00:00'` → `'2026-02-27T19:43:22.123Z'`. Fractional seconds are
 * truncated to milliseconds; a value without an offset is read as UTC. Err with a short reason
 * for anything else.
 */
export function parseOpenStatesInstant(value: string): Result<string, string> {
  const match = OPENSTATES_INSTANT_PATTERN.exec(value.trim());
  if (match === null) {
    return err('not an ISO-8601 date-time');
  }
  const [, date, hoursAndMinutes, seconds = '00', fraction = '', zone] = match;
  const milliseconds = fraction.padEnd(MILLISECOND_DIGITS, '0').slice(0, MILLISECOND_DIGITS);
  const instant = new Date(
    `${date}T${hoursAndMinutes}:${seconds}.${milliseconds}${normalizeOffset(zone)}`,
  );
  if (Number.isNaN(instant.getTime())) {
    return err('not a valid calendar date-time');
  }
  return ok(instant.toISOString());
}

/** True when an ISO-8601 date-time string carries a time zone designator or offset. */
export function hasExplicitOffset(value: string): boolean {
  const match = OPENSTATES_INSTANT_PATTERN.exec(value.trim());
  return match?.[5] !== undefined;
}
