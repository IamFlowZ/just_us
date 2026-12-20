/**
 * Scalar types the views carry. Views are plain JSON (they travel through Astro props and recorded
 * fixtures), so instants are ISO strings, never `Date`.
 */

/** 'YYYY-MM-DD': a Postgres `date`, as Drizzle returns it (string mode). Never a Date: no time zone can shift it. */
export type IsoDate = string;

/** 'YYYY-MM-DDTHH:mm:ss.sssZ': a `timestamptz` through Date.prototype.toISOString(). */
export type IsoInstant = string;

/** A `timestamptz` value as a view carries it. Throws RangeError on an invalid Date (programmer error). */
export function toIsoInstant(instant: Date): IsoInstant {
  return instant.toISOString();
}

/** `toIsoInstant` for a nullable column. */
export function toNullableIsoInstant(instant: Date | null): IsoInstant | null {
  return instant === null ? null : toIsoInstant(instant);
}
