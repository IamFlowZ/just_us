/**
 * `ingest indiana` flags (design §3.12, §7.2): parsed with zod at the CLI boundary, then turned into
 * a bill sync mode. `--since`, `--full`, `--from-bulk` and `--bill` are mutually exclusive.
 */
import { err, KNOWN_HOSTS, ok, type Result } from '@just-us/shared';
import { z } from 'zod';
import { INCREMENTAL_OVERLAP_MS } from '../constants.js';
import { InvalidIngestOptionsError } from '../errors.js';
import { parseIndianaBillIdentifier } from '../map/bill-identifier.js';
import { isIsoDate, toIndianaLocalDate } from '../map/calendar-dates.js';

/** The flags as commander hands them over. */
export const indianaIngestFlagsSchema = z
  .object({
    session: z.string().trim().min(1).optional(),
    since: z.string().trim().min(1).optional(),
    full: z.boolean().default(false),
    fromBulk: z.string().trim().min(1).optional(),
    /** Repeatable: --bill "HB 1001" --bill SB164. */
    bill: z.array(z.string().trim().min(1)).default([]),
    dryRun: z.boolean().default(false),
    /** Dev only: record every HTTP exchange with the shared recordingFetch. */
    recordFixtures: z.string().trim().min(1).optional(),
  })
  .superRefine((flags, context) => {
    const chosen = [
      flags.since === undefined ? null : '--since',
      flags.full ? '--full' : null,
      flags.fromBulk === undefined ? null : '--from-bulk',
      flags.bill.length > 0 ? '--bill' : null,
    ].filter((flag) => flag !== null);
    if (chosen.length > 1) {
      context.addIssue({
        code: 'custom',
        message: `${chosen.join(', ')} are mutually exclusive`,
        input: flags,
      });
    }
  });
/** Parsed flags. */
export type IndianaIngestFlags = z.output<typeof indianaIngestFlagsSchema>;

/** Where a bulk archive comes from. */
export type BulkSource =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'url'; readonly url: URL };

/** How the bills step reads bills. */
export type BillSyncMode =
  | {
      readonly kind: 'incremental';
      readonly updatedSince: Date;
      /** The Indiana-local date of `updatedSince`. */
      readonly actionSince: string;
      readonly origin: 'flag' | 'watermark';
    }
  | { readonly kind: 'full'; readonly origin: 'flag' | 'no-watermark' }
  | { readonly kind: 'bulk'; readonly source: BulkSource }
  | { readonly kind: 'identifiers'; readonly identifiers: readonly string[] };

const DATE_TIME_WITH_OFFSET_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

/** '2026-09-01' (midnight UTC) or an ISO date-time with an offset. */
export function parseSinceFlag(value: string): Result<Date, string> {
  const trimmed = value.trim();
  if (isIsoDate(trimmed)) {
    return ok(new Date(`${trimmed}T00:00:00Z`));
  }
  if (DATE_TIME_WITH_OFFSET_PATTERN.test(trimmed)) {
    const instant = new Date(trimmed);
    if (!Number.isNaN(instant.getTime())) {
      return ok(instant);
    }
  }
  return err(`--since "${value}" must be YYYY-MM-DD or an ISO date-time with an offset`);
}

/** A local path, or an https URL on data.openstates.org (the only host the archives live on). */
export function parseBulkSource(value: string): Result<BulkSource, string> {
  if (!URL_SCHEME_PATTERN.test(value)) {
    return ok({ kind: 'path', path: value });
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return err(`--from-bulk "${value}" is not a valid URL`);
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== KNOWN_HOSTS.openStatesData) {
    return err(`--from-bulk URLs must be https://${KNOWN_HOSTS.openStatesData}/…`);
  }
  return ok({ kind: 'url', url });
}

/** 'HB1001', 'hb 1001' → 'HB 1001'; the whole list or the first problem. */
export function parseBillFlags(values: readonly string[]): Result<readonly string[], string> {
  const identifiers: string[] = [];
  for (const value of values) {
    const parsed = parseIndianaBillIdentifier(value);
    if (!parsed.ok) {
      return err(`--bill ${parsed.error}`);
    }
    if (!identifiers.includes(parsed.value.display)) {
      identifiers.push(parsed.value.display);
    }
  }
  return ok(identifiers);
}

/**
 * Pure. Bulk and --bill win when given; --full rescans; --since or else the last successful
 * watermark minus one day gives an incremental window whose `action_since` is its Indiana-local
 * date; no flag and no watermark → full.
 */
export function resolveBillSyncMode(
  flags: IndianaIngestFlags,
  lastWatermark: Date | null,
): Result<BillSyncMode, InvalidIngestOptionsError> {
  if (flags.fromBulk !== undefined) {
    const source = parseBulkSource(flags.fromBulk);
    return source.ok
      ? ok({ kind: 'bulk', source: source.value })
      : err(new InvalidIngestOptionsError([source.error]));
  }
  if (flags.bill.length > 0) {
    const identifiers = parseBillFlags(flags.bill);
    return identifiers.ok
      ? ok({ kind: 'identifiers', identifiers: identifiers.value })
      : err(new InvalidIngestOptionsError([identifiers.error]));
  }
  if (flags.full) {
    return ok({ kind: 'full', origin: 'flag' });
  }
  if (flags.since !== undefined) {
    const since = parseSinceFlag(flags.since);
    return since.ok
      ? ok({
          kind: 'incremental',
          updatedSince: since.value,
          actionSince: toIndianaLocalDate(since.value),
          origin: 'flag',
        })
      : err(new InvalidIngestOptionsError([since.error]));
  }
  if (lastWatermark !== null) {
    const updatedSince = new Date(lastWatermark.getTime() - INCREMENTAL_OVERLAP_MS);
    return ok({
      kind: 'incremental',
      updatedSince,
      actionSince: toIndianaLocalDate(updatedSince),
      origin: 'watermark',
    });
  }
  return ok({ kind: 'full', origin: 'no-watermark' });
}

/**
 * Checks every flag's own format up front (before any request): the exclusions are in the schema,
 * and this catches a malformed --since, --from-bulk or --bill before the run starts.
 */
export function validateIndianaIngestFlags(
  raw: unknown,
): Result<IndianaIngestFlags, InvalidIngestOptionsError> {
  const parsed = indianaIngestFlagsSchema.safeParse(raw);
  if (!parsed.success) {
    return err(
      new InvalidIngestOptionsError(
        parsed.error.issues.map((issue) =>
          issue.path.length === 0 ? issue.message : `${issue.path.join('.')}: ${issue.message}`,
        ),
      ),
    );
  }
  const problems = [
    parsed.data.since === undefined ? null : parseSinceFlag(parsed.data.since),
    parsed.data.fromBulk === undefined ? null : parseBulkSource(parsed.data.fromBulk),
    parseBillFlags(parsed.data.bill),
  ].flatMap((result) => (result === null || result.ok ? [] : [result.error]));
  return problems.length === 0 ? ok(parsed.data) : err(new InvalidIngestOptionsError(problems));
}
