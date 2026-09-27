import type { z } from 'zod';
import { scrubStreetAddresses } from '../logging/redaction.js';

/** How many issues error messages and `HttpSchemaMismatchError.issues` keep. */
export const DEFAULT_SCHEMA_ISSUE_LIMIT = 5;

/** Placeholder path for an issue about the parsed value itself. */
export const ROOT_SCHEMA_ISSUE_PATH = '(root)' as const;

/**
 * One zod issue reduced to log-safe fields. Never carries the offending input value, only where it
 * was (`members[0].bioguideId`), zod's issue code, and zod's message.
 */
export interface SchemaIssueSummary {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/** Anything that carries zod issues: a `z.ZodError`, or the `error` of a failed `safeParse`. */
export interface SchemaIssueSource {
  readonly issues: readonly z.core.$ZodIssue[];
}

const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function formatPathSegment(segment: PropertyKey, isFirstSegment: boolean): string {
  if (typeof segment === 'number') {
    return `[${segment}]`;
  }
  if (typeof segment === 'symbol') {
    return `[${segment.toString()}]`;
  }
  if (IDENTIFIER_PATTERN.test(segment)) {
    return isFirstSegment ? segment : `.${segment}`;
  }
  // Keys such as '@_lis_member_id' or '#text' (fast-xml-parser) are quoted so the path stays unambiguous.
  return `[${JSON.stringify(segment)}]`;
}

/** Renders a zod issue path as `members[0].bioguideId`; an empty path is `(root)`. */
export function formatSchemaIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) {
    return ROOT_SCHEMA_ISSUE_PATH;
  }
  return path.map((segment, index) => formatPathSegment(segment, index === 0)).join('');
}

/**
 * Summarises the first `limit` issues of a zod error in document order. Shared by
 * `HttpSchemaMismatchError` and by callers that `safeParse` records one by one (a page of bills), so
 * both report problems in the same shape. Messages are address-scrubbed in case a custom refinement
 * echoes its input.
 */
export function summarizeSchemaIssues(
  error: SchemaIssueSource,
  limit: number = DEFAULT_SCHEMA_ISSUE_LIMIT,
): readonly SchemaIssueSummary[] {
  if (!Number.isInteger(limit) || limit < 0) {
    throw new RangeError(
      `summarizeSchemaIssues: limit must be a non-negative integer, got ${limit}`,
    );
  }
  return Object.freeze(
    error.issues.slice(0, limit).map(
      (issue): SchemaIssueSummary =>
        Object.freeze({
          path: formatSchemaIssuePath(issue.path),
          code: issue.code,
          message: scrubStreetAddresses(issue.message),
        }),
    ),
  );
}

/** `members[0].bioguideId: Invalid input: expected string, received number; …` for error messages. */
export function formatSchemaIssues(issues: readonly SchemaIssueSummary[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
}
