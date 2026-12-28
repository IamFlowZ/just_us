/**
 * The boundary for Caddy's filtered access log (M2-25 §3.2): one JSON line → {@link AccessLogEntry}.
 * Derived from recorded lines (fixtures/access-log.ndjson). Extra keys are ignored, never kept.
 */
import { err, ok, type Result } from '@just-us/shared';
import { z } from 'zod';
import { METHOD_CLASSES, type MethodClass, PAGE_TYPES, type PageType } from './page-view-key.js';

const MILLISECONDS_PER_SECOND = 1_000;
/** 9999-12-31T23:59:59Z: beyond it a Date no longer prints as YYYY-MM-DD. */
const LATEST_EPOCH_SECONDS = 253_402_300_799;

/** The keys the fold reads from a line. */
export const accessLogLineSchema = z.object({
  msg: z.literal('handled request'),
  /** Unix seconds with a fraction. */
  ts: z.number().positive().max(LATEST_EPOCH_SECONDS),
  /** 0 when the client left before any response. */
  status: z.number().int().min(0).max(599),
  // Absent on the automatic HTTP→HTTPS redirect, which runs outside the site block.
  page_type: z.enum(PAGE_TYPES).default('other'),
  method: z.enum(METHOD_CLASSES).default('OTHER'),
  referrer_host: z.string().default(''),
  // Absent unless the page exists in the release.
  page_path: z
    .string()
    .regex(/^(\/[a-z0-9/-]*)?$/)
    .default(''),
});

/** One request, as the filtered log describes it. */
export interface AccessLogEntry {
  readonly at: Date;
  readonly status: number;
  readonly pageType: PageType;
  readonly method: MethodClass;
  readonly referrerHost: string;
  readonly pagePath: string;
}

/** Why a line could not be read. */
export type AccessLogLineProblem = 'not-json' | 'unexpected-shape';

/** Pure. Never returns or logs the line itself. */
export function parseAccessLogLine(line: string): Result<AccessLogEntry, AccessLogLineProblem> {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    // Expected for a line torn by a crash; the caller counts it.
    return err('not-json');
  }
  const parsed = accessLogLineSchema.safeParse(json);
  if (!parsed.success) {
    return err('unexpected-shape');
  }
  const { ts, status, page_type, method, referrer_host, page_path } = parsed.data;
  return ok({
    at: new Date(ts * MILLISECONDS_PER_SECOND),
    status,
    pageType: page_type,
    method,
    referrerHost: referrer_host,
    pagePath: page_path,
  });
}
