/**
 * Shared plumbing for parsing stored jsonb at the read boundary: a zod failure becomes
 * WebStoredDataInvalidError carrying issue paths and codes, never the payload.
 */
import { formatSchemaIssues, summarizeSchemaIssues } from '@just-us/shared';
import type { z } from 'zod';
import { type StoredValueLocation, WebStoredDataInvalidError } from '../errors.js';

/** 'YYYY-MM-DD', the shape of a calendar date inside stored JSON. */
export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Parses `value` with `schema`, or throws WebStoredDataInvalidError at `location`. */
export function parseStoredJson<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  location: StoredValueLocation,
): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new WebStoredDataInvalidError(
      location,
      `does not match its recorded shape: ${formatSchemaIssues(summarizeSchemaIssues(parsed.error))}`,
      parsed.error,
    );
  }
  return parsed.data;
}
