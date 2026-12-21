/**
 * Errors the Indiana ingest throws on purpose (design §5.2). Every class carries a stable
 * `OPENSTATES_` code and a frozen, log-safe context: ids, identifiers, counts, file names; never
 * the API key, never a URL with credentials.
 */
import { type HttpRetryExhaustedError, JustUsError } from '@just-us/shared';
import {
  type BulkFormatProblem,
  describeBulkFormatProblem,
  describeZipArchiveProblem,
  type ZipArchiveProblem,
} from './bulk/bulk-problems.js';

/** Stable codes of the Indiana ingest's errors. */
export const OPENSTATES_ERROR_CODES = {
  API_KEY_MISSING: 'OPENSTATES_API_KEY_MISSING',
  INVALID_OPTIONS: 'OPENSTATES_INVALID_OPTIONS',
  SESSION_NOT_FOUND: 'OPENSTATES_SESSION_NOT_FOUND',
  ROSTER_INCOMPLETE: 'OPENSTATES_ROSTER_INCOMPLETE',
  /** Unreadable path, non-https or foreign-host URL. */
  BULK_SOURCE_INVALID: 'OPENSTATES_BULK_SOURCE_INVALID',
  /** Not a zip, truncated, CRC/size mismatch, duplicate entry, too large. */
  BULK_ARCHIVE_INVALID: 'OPENSTATES_BULK_ARCHIVE_INVALID',
  /** zip64, multi-disk, encrypted, compression method other than stored or deflate. */
  BULK_ARCHIVE_UNSUPPORTED: 'OPENSTATES_BULK_ARCHIVE_UNSUPPORTED',
  /** README, format major other than 2, missing file or columns, bad CSV or UTF-8. */
  BULK_FORMAT_UNSUPPORTED: 'OPENSTATES_BULK_FORMAT_UNSUPPORTED',
  BULK_SESSION_MISMATCH: 'OPENSTATES_BULK_SESSION_MISMATCH',
  /** The archive was generated before the session's bills watermark. */
  BULK_ARCHIVE_STALE: 'OPENSTATES_BULK_ARCHIVE_STALE',
  /** A bill's roll-call key is live under another bill; that bill is a load-conflict, never thrown past the step. */
  VOTE_KEY_CONFLICT: 'OPENSTATES_VOTE_KEY_CONFLICT',
  /** Recorded in `ingest_runs.error`; never thrown past the command. */
  QUOTA_STOP: 'OPENSTATES_QUOTA_STOP',
  /** Open States still answered 429 after a minute-window wait: the daily quota is presumed spent. */
  RATE_LIMIT_PERSISTED: 'OPENSTATES_RATE_LIMIT_PERSISTED',
  /** M2-17. A GitHub listing or raw file of openstates/people could not be fetched. */
  PEOPLE_REPO_UNAVAILABLE: 'OPENSTATES_PEOPLE_REPO_UNAVAILABLE',
  /** M2-17. A directory listing failed its schema, was truncated, or named a path outside the directory. */
  PEOPLE_REPO_LISTING_INVALID: 'OPENSTATES_PEOPLE_REPO_LISTING_INVALID',
  PEOPLE_REPO_COMMIT_INVALID: 'OPENSTATES_PEOPLE_REPO_COMMIT_INVALID',
} as const;
/** One of the values of {@link OPENSTATES_ERROR_CODES}. */
export type OpenStatesErrorCode =
  (typeof OPENSTATES_ERROR_CODES)[keyof typeof OPENSTATES_ERROR_CODES];

/** `OPENSTATES_API_KEY` is not set; thrown when the Open States client is constructed. */
export class OpenStatesApiKeyMissingError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.API_KEY_MISSING
> {
  constructor() {
    super({
      code: OPENSTATES_ERROR_CODES.API_KEY_MISSING,
      message:
        'OPENSTATES_API_KEY is not set. `ingest indiana` always reads sessions and people from the Open States API; add the key to .env (see .env.example).',
    });
  }
}

/** Conflicting or malformed command-line flags. */
export class InvalidIngestOptionsError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.INVALID_OPTIONS
> {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super({
      code: OPENSTATES_ERROR_CODES.INVALID_OPTIONS,
      message: `Invalid ingest indiana options: ${problems.join('; ')}`,
      context: { problems },
    });
    this.problems = Object.freeze([...problems]);
  }
}

/** The requested session (or the bulk archive's) is not among the jurisdiction's sessions. */
export class OpenStatesSessionNotFoundError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.SESSION_NOT_FOUND
> {
  readonly requested: string;
  readonly available: readonly string[];

  constructor(requested: string, available: readonly string[]) {
    super({
      code: OPENSTATES_ERROR_CODES.SESSION_NOT_FOUND,
      message: `Open States has no Indiana session "${requested}"; available: ${available.join(', ')}`,
      context: { requested, available },
    });
    this.requested = requested;
    this.available = Object.freeze([...available]);
  }
}

/** The current roster is incomplete, so nobody is deactivated (design §4.2 step 2). */
export class OpenStatesRosterIncompleteError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.ROSTER_INCOMPLETE
> {
  readonly received: number;
  readonly totalItems: number;
  readonly minimum: number;

  constructor(input: {
    readonly received: number;
    readonly totalItems: number;
    readonly minimum: number;
  }) {
    super({
      code: OPENSTATES_ERROR_CODES.ROSTER_INCOMPLETE,
      message: `Open States returned ${input.received} usable current legislators (of ${input.totalItems} listed; at least ${input.minimum} expected); nobody was deactivated`,
      context: { ...input },
    });
    this.received = input.received;
    this.totalItems = input.totalItems;
    this.minimum = input.minimum;
  }
}

/** `--from-bulk` names an unreadable path, or a URL that is not https on data.openstates.org. */
export class OpenStatesBulkSourceError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.BULK_SOURCE_INVALID
> {
  readonly source: string;

  constructor(source: string, reason: string, cause?: unknown) {
    super({
      code: OPENSTATES_ERROR_CODES.BULK_SOURCE_INVALID,
      message: `Cannot use bulk source ${source}: ${reason}`,
      cause,
      context: { source, reason },
    });
    this.source = source;
  }
}

/** The bulk file is not a zip we can read. */
export class OpenStatesBulkArchiveError extends JustUsError<
  | typeof OPENSTATES_ERROR_CODES.BULK_ARCHIVE_INVALID
  | typeof OPENSTATES_ERROR_CODES.BULK_ARCHIVE_UNSUPPORTED
> {
  readonly problem: ZipArchiveProblem;

  constructor(problem: ZipArchiveProblem) {
    super({
      code:
        problem.kind === 'unsupported'
          ? OPENSTATES_ERROR_CODES.BULK_ARCHIVE_UNSUPPORTED
          : OPENSTATES_ERROR_CODES.BULK_ARCHIVE_INVALID,
      message: `Bulk archive: ${describeZipArchiveProblem(problem)}`,
      context: { problem },
    });
    this.problem = problem;
  }
}

/** The zip is readable but its contents are not the Open States CSV export format 2.x. */
export class OpenStatesBulkFormatError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.BULK_FORMAT_UNSUPPORTED
> {
  readonly problem: BulkFormatProblem;

  constructor(problem: BulkFormatProblem) {
    super({
      code: OPENSTATES_ERROR_CODES.BULK_FORMAT_UNSUPPORTED,
      message: `Bulk CSV export: ${describeBulkFormatProblem(problem)}`,
      context: { problem },
    });
    this.problem = problem;
  }
}

/** One vote key of a bill that is live under another bill. */
export interface VoteKeyConflict {
  /** `votes.source_id`, e.g. 'in:2026:house:rc:344'. */
  readonly voteKey: string;
  /** `bills.source_id` of the bill that holds it now; null for a vote without a bill. */
  readonly heldByBillSourceId: string | null;
}

/**
 * A bill's vote set names a roll call that is live under another bill. Loading it would move the
 * vote here, and the other bill's next load would move it back, so the bill's transaction is rolled
 * back instead and the step counts it as a 'load-conflict'; the run continues.
 */
export class OpenStatesVoteKeyConflictError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.VOTE_KEY_CONFLICT
> {
  readonly billSourceId: string;
  readonly conflicts: readonly VoteKeyConflict[];

  constructor(billSourceId: string, conflicts: readonly VoteKeyConflict[]) {
    super({
      code: OPENSTATES_ERROR_CODES.VOTE_KEY_CONFLICT,
      message: `Bill ${billSourceId} lists votes already live under another bill: ${conflicts
        .map(
          (conflict) =>
            `${conflict.voteKey} (held by ${conflict.heldByBillSourceId ?? 'a vote without a bill'})`,
        )
        .join(', ')}`,
      context: { billSourceId, conflicts },
    });
    this.billSourceId = billSourceId;
    this.conflicts = Object.freeze([...conflicts]);
  }
}

/**
 * The bulk archive was generated before the session's bills watermark: its bills would overwrite
 * newer data (marking later votes removed) and the run would move the watermark back. Refused
 * before any request or write.
 */
export class OpenStatesBulkArchiveStaleError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.BULK_ARCHIVE_STALE
> {
  readonly session: string;
  readonly generatedAt: string;
  readonly watermark: string;

  constructor(input: {
    readonly session: string;
    readonly generatedAt: string;
    readonly watermark: string;
  }) {
    super({
      code: OPENSTATES_ERROR_CODES.BULK_ARCHIVE_STALE,
      message: `The bulk archive of session ${input.session} was generated at ${input.generatedAt}, before the bills watermark ${input.watermark}; download a newer archive or run without --from-bulk`,
      context: { ...input },
    });
    this.session = input.session;
    this.generatedAt = input.generatedAt;
    this.watermark = input.watermark;
  }
}

/** `--session` disagrees with the session the bulk archive's README names. */
export class OpenStatesBulkSessionMismatchError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.BULK_SESSION_MISMATCH
> {
  readonly archiveSession: string;
  readonly requestedSession: string;

  constructor(archiveSession: string, requestedSession: string) {
    super({
      code: OPENSTATES_ERROR_CODES.BULK_SESSION_MISMATCH,
      message: `The bulk archive holds session ${archiveSession}, but --session ${requestedSession} was requested`,
      context: { archiveSession, requestedSession },
    });
    this.archiveSession = archiveSession;
    this.requestedSession = requestedSession;
  }
}

/**
 * Thrown by the Open States client when a request's retries end on 429 a second time, after a
 * minute-window wait. The refused request was this process's first of a fresh server minute, so the
 * per-minute limit is not the cause: the daily quota (250 per key per UTC day) is spent, or another
 * process is using the key. `classifyIngestStop` turns it into the 'server-daily-quota' stop (exit 75).
 */
export class OpenStatesRateLimitPersistedError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.RATE_LIMIT_PERSISTED
> {
  /** 'GET https://v3.openstates.org/people?…' (the key travels in a header, never in the endpoint). */
  readonly endpoint: string;
  /** The minute-window wait that preceded the second refusal. */
  readonly waitedMs: number;

  constructor(input: {
    readonly endpoint: string;
    readonly waitedMs: number;
    /** The second exhaustion, with its attempt history. */
    readonly cause: HttpRetryExhaustedError;
  }) {
    const seconds = Math.round(input.waitedMs / 1_000);
    super({
      code: OPENSTATES_ERROR_CODES.RATE_LIMIT_PERSISTED,
      message: `${input.endpoint} still answered 429 after a ${seconds} s wait for a new minute window: the Open States daily quota is probably spent, or another process is using the key`,
      cause: input.cause,
      context: { endpoint: input.endpoint, waitedMs: input.waitedMs },
    });
    this.endpoint = input.endpoint;
    this.waitedMs = input.waitedMs;
  }
}

/**
 * M2-17. A request to GitHub for openstates/people failed: a miss (404, redirect, wrong content), a
 * non-2xx after retries (GitHub's 403 rate limit included), a timeout or a network error. The run
 * fails with nothing written, because every fetch precedes every write.
 */
export class OpenStatesPeopleRepoUnavailableError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.PEOPLE_REPO_UNAVAILABLE
> {
  /** The public repository URL (listings carry `?ref=<sha>`, which is not a secret). */
  readonly url: string;

  constructor(input: {
    readonly url: string;
    /** The final HTTP status, when the exchange completed. */
    readonly status?: number | undefined;
    /** The HttpMiss kind, for a completed exchange without a usable body. */
    readonly missKind?: string | undefined;
    readonly cause?: unknown;
  }) {
    const outcome =
      input.missKind !== undefined
        ? `${input.missKind}${input.status === undefined ? '' : ` (HTTP ${input.status})`}`
        : input.status !== undefined
          ? `HTTP ${input.status}`
          : 'the request failed';
    super({
      code: OPENSTATES_ERROR_CODES.PEOPLE_REPO_UNAVAILABLE,
      message: `openstates/people is unavailable at ${input.url}: ${outcome}. GitHub allows 60 anonymous API requests per hour; re-run later.`,
      cause: input.cause,
      context: {
        url: input.url,
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.missKind === undefined ? {} : { missKind: input.missKind }),
      },
    });
    this.url = input.url;
  }
}

/** M2-17. Why a directory listing of openstates/people was refused. */
export const PEOPLE_REPO_LISTING_PROBLEMS = [
  'schema-mismatch',
  'truncated',
  'path-outside-directory',
] as const;
/** One of {@link PEOPLE_REPO_LISTING_PROBLEMS}. */
export type PeopleRepoListingProblem = (typeof PEOPLE_REPO_LISTING_PROBLEMS)[number];

/** M2-17. A directory listing we cannot trust to be the whole directory at the commit. */
export class OpenStatesPeopleRepoListingError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.PEOPLE_REPO_LISTING_INVALID
> {
  readonly directory: string;
  readonly commit: string;
  readonly problem: PeopleRepoListingProblem;

  constructor(input: {
    readonly directory: string;
    readonly commit: string;
    readonly problem: PeopleRepoListingProblem;
    /** A schema summary or the offending entry name; never a file body. */
    readonly detail: string;
  }) {
    super({
      code: OPENSTATES_ERROR_CODES.PEOPLE_REPO_LISTING_INVALID,
      message: `The openstates/people listing of ${input.directory} at ${input.commit} is unusable (${input.problem}): ${input.detail}`,
      context: { ...input },
    });
    this.directory = input.directory;
    this.commit = input.commit;
    this.problem = input.problem;
  }
}

/**
 * M2-17. A commit that is not a 7–40 character lowercase hex SHA reached a URL builder. The CLI
 * already refuses one; this guards the builders against any other caller (a `..` or `/` would
 * otherwise address another path on raw.githubusercontent.com).
 */
export class OpenStatesPeopleRepoCommitInvalidError extends JustUsError<
  typeof OPENSTATES_ERROR_CODES.PEOPLE_REPO_COMMIT_INVALID
> {
  readonly commit: string;

  constructor(commit: string) {
    super({
      code: OPENSTATES_ERROR_CODES.PEOPLE_REPO_COMMIT_INVALID,
      message: `Not a git commit SHA (7 to 40 lowercase hex characters): ${JSON.stringify(commit)}`,
      context: { commit },
    });
    this.commit = commit;
  }
}
