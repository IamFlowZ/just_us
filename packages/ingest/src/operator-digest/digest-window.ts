/**
 * The week a digest covers, as computed by deploy/bin/just-us-digest: seven UTC days, Monday to Sunday
 * (M2-26 first amendment: `page_views_daily` counts UTC days).
 */
import { z } from 'zod';
import { DigestWindowError } from '../common/errors.js';
import { toUtcDay } from '../page-views/page-view-key.js';

const SECONDS_PER_DAY = 86_400;
const DAYS_PER_WEEK = 7;
const MILLISECONDS_PER_SECOND = 1_000;
const MONDAY = 1;

/** Instants are ISO-8601 UTC strings. */
export interface DigestWindow {
  /** Monday 00:00 UTC, inclusive. */
  readonly startAt: string;
  /** The next Monday 00:00 UTC, exclusive. */
  readonly endAt: string;
  /** Alerts are read from here (when the previous digest was collected) to collectedAt. */
  readonly alertsSinceAt: string;
  readonly collectedAt: string;
  /** The stored cursor was later than collectedAt, so the host script went back one week instead. */
  readonly alertCursorWasReset?: true;
}

const epochSeconds = z.number().int().positive().max(253_402_300_799);
const windowSchema = z
  .object({
    startAt: epochSeconds,
    endAt: epochSeconds,
    alertsSinceAt: epochSeconds,
    collectedAt: epochSeconds,
    alertCursorWasReset: z.literal(true).optional(),
  })
  .refine(({ startAt, endAt }) => endAt - startAt === DAYS_PER_WEEK * SECONDS_PER_DAY, {
    message: 'the window is not seven days',
  })
  .refine(
    ({ startAt }) =>
      startAt % SECONDS_PER_DAY === 0 &&
      new Date(startAt * MILLISECONDS_PER_SECOND).getUTCDay() === MONDAY,
    { message: 'the window does not start on a Monday at 00:00 UTC' },
  )
  .refine(
    ({ endAt, alertsSinceAt, collectedAt }) => endAt <= collectedAt && alertsSinceAt <= collectedAt,
    { message: 'the window was collected before it ended' },
  );

function toInstant(seconds: number): string {
  return new Date(seconds * MILLISECONDS_PER_SECOND).toISOString();
}

/**
 * Pure. Parses window.json (`null`: the file is absent).
 * @throws DigestWindowError: without a window no figure means anything.
 */
export function parseDigestWindow(text: string | null): DigestWindow {
  if (text === null) {
    throw new DigestWindowError('window.json is missing');
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (cause) {
    throw new DigestWindowError('window.json is not JSON', cause);
  }
  const parsed = windowSchema.safeParse(json);
  if (!parsed.success) {
    throw new DigestWindowError(
      `window.json is invalid: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
    );
  }
  return {
    startAt: toInstant(parsed.data.startAt),
    endAt: toInstant(parsed.data.endAt),
    alertsSinceAt: toInstant(parsed.data.alertsSinceAt),
    collectedAt: toInstant(parsed.data.collectedAt),
    ...(parsed.data.alertCursorWasReset === true ? { alertCursorWasReset: true } : {}),
  };
}

/** Pure. Whether an instant lies in the week. */
export function isInWindow(at: Date, window: DigestWindow): boolean {
  return at.getTime() >= Date.parse(window.startAt) && at.getTime() < Date.parse(window.endAt);
}

/** Pure. The week's Sunday, YYYY-MM-DD. */
export function lastDayOf(window: DigestWindow): string {
  return toUtcDay(new Date(Date.parse(window.endAt) - 1));
}

/** Pure. The ISO week of the window's Monday, `2026-W52`: the name of its object in S3. */
export function isoWeekOf(window: DigestWindow): string {
  const monday = Date.parse(window.startAt);
  const millisecondsPerDay = SECONDS_PER_DAY * MILLISECONDS_PER_SECOND;
  // A week belongs to the year of its Thursday, and is that year's nth Thursday.
  const thursday = new Date(monday + 3 * millisecondsPerDay);
  const year = thursday.getUTCFullYear();
  const dayOfYear = (thursday.getTime() - Date.UTC(year, 0, 1)) / millisecondsPerDay;
  const week = Math.floor(dayOfYear / DAYS_PER_WEEK) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}
