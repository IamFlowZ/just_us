/**
 * `ingest federal` options: the steps, their `ingest_runs` scopes, and the zod-backed parser that
 * validates every flag before any I/O.
 */
import { err, ok, type Result } from '@just-us/shared';
import { z } from 'zod';
import { type IngestArgumentIssue, InvalidIngestArgumentError } from '../common/errors.js';
import { type CongressSession, congressForDate, EARLIEST_HOUSE_VOTE_CONGRESS } from './calendar.js';
import { formatOrdinal } from './ordinal.js';

/** The steps `--only` can select. */
export const FEDERAL_STEPS = ['members', 'bills', 'votes'] as const;
/** One of {@link FEDERAL_STEPS}. */
export type FederalStep = (typeof FEDERAL_STEPS)[number];

/**
 * Full-run order: members first (ids for resolution); votes before bills so vote-linked bills
 * hydrate in the same run.
 */
export const FEDERAL_STEP_ORDER: readonly FederalStep[] = ['members', 'votes', 'bills'];

/** `ingest_runs.source` of every federal scope, the Clerk fallback included. */
export const FEDERAL_SOURCE = 'congress_gov' as const;

/** `ingest_runs.scope` prefix shared by the federal scopes (stale-run cleanup). */
export const FEDERAL_SCOPE_PREFIX = 'federal:' as const;

/** 'federal:members:119' */
export function membersScope(congress: number): string {
  return `${FEDERAL_SCOPE_PREFIX}members:${congress}`;
}

/** 'federal:bills:119' */
export function billsScope(congress: number): string {
  return `${FEDERAL_SCOPE_PREFIX}bills:${congress}`;
}

/** 'federal:votes:119-2': House roll calls (M1-05 uses source 'senate_gov' and its own scope). */
export function houseVotesScope(congress: number, session: CongressSession): string {
  return `${FEDERAL_SCOPE_PREFIX}votes:${congress}-${session}`;
}

/** `--hydrate all`. */
export const HYDRATE_ALL = 'all' as const;
/** Bills per run for a bare `--hydrate` (≈ 1,100 requests ≈ 13 min at 5,000/h). */
export const DEFAULT_HYDRATION_BUDGET = 250;

/** Validated options of one `ingest federal` invocation. */
export interface FederalIngestOptions {
  readonly congress: number;
  /** `--since`; undefined → each scope's default from its last successful watermark. */
  readonly explicitSince: Date | undefined;
  /** `--only`; undefined → every step in {@link FEDERAL_STEP_ORDER}. */
  readonly only: FederalStep | undefined;
  /** Bills to hydrate: 0 = none, `Number.POSITIVE_INFINITY` = all. */
  readonly hydrationBudget: number;
  readonly dryRun: boolean;
  /** `--max-vanished <n>`: most stored Senate votes one full pass may mark removed (default 5). */
  readonly maxVanishedVotes?: number | undefined;
  /** `--allow-stale-menu`: accept a Senate menu older than the last trusted one. */
  readonly allowStaleMenu?: boolean | undefined;
  /**
   * `--rate <n>`: api.congress.gov requests per hour for this process. Absent:
   * CONGRESS_GOV_REQUESTS_PER_HOUR (5,000).
   */
  readonly congressGovRequestsPerHour?: number | undefined;
  /** `--refresh`: a full pass of every Senate session of the congress, closed sessions included. */
  readonly refreshSenateSessions?: boolean | undefined;
}

/** commander's option bag for `ingest federal` (every value still a string or flag). */
const rawFederalOptionsSchema = z
  .object({
    congress: z.string().optional(),
    since: z.string().optional(),
    only: z.string().optional(),
    hydrate: z.union([z.literal(true), z.string()]).optional(),
    dryRun: z.boolean().optional(),
    maxVanished: z.string().optional(),
    allowStaleMenu: z.boolean().optional(),
    rate: z.string().optional(),
    refresh: z.boolean().optional(),
  })
  .loose();

const INTEGER_TEXT = /^\d+$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

function isFederalStep(value: string): value is FederalStep {
  return FEDERAL_STEPS.some((step) => step === value);
}

/** 'YYYY-MM-DD' (00:00 UTC) or an ISO date-time with `Z` or an offset; undefined when neither parses. */
export function parseSinceArgument(value: string): Date | undefined {
  const trimmed = value.trim();
  if (DATE_ONLY.test(trimmed)) {
    const instant = new Date(`${trimmed}T00:00:00Z`);
    return Number.isNaN(instant.getTime()) || instant.toISOString().slice(0, 10) !== trimmed
      ? undefined
      : instant;
  }
  if (ISO_DATE_TIME_WITH_ZONE.test(trimmed)) {
    const instant = new Date(trimmed);
    return Number.isNaN(instant.getTime()) ? undefined : instant;
  }
  return undefined;
}

function parseCongress(
  value: string | undefined,
  current: number,
  issues: IngestArgumentIssue[],
): number {
  if (value === undefined) {
    return current;
  }
  const trimmed = value.trim();
  const congress = INTEGER_TEXT.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(congress)) {
    issues.push({ option: '--congress', problem: `must be an integer, got "${value}"` });
    return current;
  }
  if (congress < EARLIEST_HOUSE_VOTE_CONGRESS || congress > current) {
    issues.push({
      option: '--congress',
      problem: `must be between ${EARLIEST_HOUSE_VOTE_CONGRESS} and ${current} (the current congress), got ${congress}`,
    });
  }
  return congress;
}

function parseSince(
  value: string | undefined,
  now: Date,
  issues: IngestArgumentIssue[],
): Date | undefined {
  if (value === undefined) {
    return undefined;
  }
  const since = parseSinceArgument(value);
  if (since === undefined) {
    issues.push({
      option: '--since',
      problem: `must be YYYY-MM-DD or an ISO date-time with Z or an offset, got "${value}"`,
    });
    return undefined;
  }
  if (since.getTime() > now.getTime()) {
    issues.push({
      option: '--since',
      problem: `must not be in the future (${since.toISOString()})`,
    });
  }
  return since;
}

function parseOnly(
  value: string | undefined,
  issues: IngestArgumentIssue[],
): FederalStep | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!isFederalStep(trimmed)) {
    issues.push({
      option: '--only',
      problem: `must be one of ${FEDERAL_STEPS.join(', ')}, got "${value}"`,
    });
    return undefined;
  }
  return trimmed;
}

function parseHydrationBudget(
  value: true | string | undefined,
  only: FederalStep | undefined,
  issues: IngestArgumentIssue[],
): number {
  if (value === undefined) {
    return 0;
  }
  if (only !== undefined && only !== 'bills') {
    issues.push({ option: '--hydrate', problem: `needs the bills step, but --only is ${only}` });
  }
  if (value === true) {
    return DEFAULT_HYDRATION_BUDGET;
  }
  const trimmed = value.trim();
  if (trimmed === HYDRATE_ALL) {
    return Number.POSITIVE_INFINITY;
  }
  const budget = INTEGER_TEXT.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(budget) || budget < 1) {
    issues.push({
      option: '--hydrate',
      problem: `must be a positive integer or "${HYDRATE_ALL}", got "${value}"`,
    });
    return 0;
  }
  return budget;
}

/** `--max-vanished <n>`: a non-negative integer; undefined when absent or invalid (an issue is pushed). */
function parseMaxVanished(
  value: string | undefined,
  issues: IngestArgumentIssue[],
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  const maxVanished = INTEGER_TEXT.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(maxVanished)) {
    issues.push({
      option: '--max-vanished',
      problem: `must be a non-negative integer, got "${value}"`,
    });
    return undefined;
  }
  return maxVanished;
}

/** `--rate <n>`: a positive safe integer (digits only); undefined when absent or invalid (an issue is pushed). */
function parseRequestsPerHour(
  value: string | undefined,
  issues: IngestArgumentIssue[],
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  const requestsPerHour = INTEGER_TEXT.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isSafeInteger(requestsPerHour) || requestsPerHour < 1) {
    issues.push({
      option: '--rate',
      problem: `must be a positive integer (requests per hour), got "${value}"`,
    });
    return undefined;
  }
  return requestsPerHour;
}

/** The Senate flags need the votes step, as `--hydrate` needs the bills step. */
function checkVotesStepFlags(
  flags: {
    readonly maxVanished: boolean;
    readonly allowStaleMenu: boolean;
    readonly refresh: boolean;
  },
  only: FederalStep | undefined,
  issues: IngestArgumentIssue[],
): void {
  if (only === undefined || only === 'votes') {
    return;
  }
  const given: readonly (readonly [string, boolean])[] = [
    ['--max-vanished', flags.maxVanished],
    ['--allow-stale-menu', flags.allowStaleMenu],
    ['--refresh', flags.refresh],
  ];
  for (const [option, present] of given) {
    if (present) {
      issues.push({ option, problem: `needs the votes step, but --only is ${only}` });
    }
  }
}

/**
 * Validates commander's option bag against `now` (for the current congress and the future-`--since`
 * rule). Every problem is reported at once; nothing here does I/O.
 */
export function parseFederalOptions(
  raw: unknown,
  now: Date,
): Result<FederalIngestOptions, InvalidIngestArgumentError> {
  const parsed = rawFederalOptionsSchema.safeParse(raw);
  if (!parsed.success) {
    return err(
      new InvalidIngestArgumentError(
        parsed.error.issues.map((issue) => ({
          option: `--${issue.path.map(String).join('.') || 'options'}`,
          problem: issue.message,
        })),
      ),
    );
  }
  const issues: IngestArgumentIssue[] = [];
  const current = congressForDate(now);
  const congress = parseCongress(parsed.data.congress, current, issues);
  const explicitSince = parseSince(parsed.data.since, now, issues);
  const only = parseOnly(parsed.data.only, issues);
  const hydrationBudget = parseHydrationBudget(parsed.data.hydrate, only, issues);
  const maxVanishedVotes = parseMaxVanished(parsed.data.maxVanished, issues);
  const allowStaleMenu = parsed.data.allowStaleMenu ?? false;
  const congressGovRequestsPerHour = parseRequestsPerHour(parsed.data.rate, issues);
  const refreshSenateSessions = parsed.data.refresh ?? false;
  checkVotesStepFlags(
    {
      maxVanished: parsed.data.maxVanished !== undefined,
      allowStaleMenu,
      refresh: refreshSenateSessions,
    },
    only,
    issues,
  );
  if (only === 'members' && congress !== current) {
    issues.push({
      option: '--only',
      problem: `members can only be listed for the current congress (${current}); Congress.gov has no "current members" for the ${formatOrdinal(congress)}`,
    });
  }
  if (issues.length > 0) {
    return err(new InvalidIngestArgumentError(issues));
  }
  return ok({
    congress,
    explicitSince,
    only,
    hydrationBudget,
    dryRun: parsed.data.dryRun ?? false,
    ...(maxVanishedVotes === undefined ? {} : { maxVanishedVotes }),
    ...(allowStaleMenu ? { allowStaleMenu } : {}),
    ...(congressGovRequestsPerHour === undefined ? {} : { congressGovRequestsPerHour }),
    ...(refreshSenateSessions ? { refreshSenateSessions } : {}),
  });
}
