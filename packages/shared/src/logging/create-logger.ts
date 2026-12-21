import pino, { type DestinationStream, type Logger } from 'pino';
import pinoPretty from 'pino-pretty';
import { isJustUsError } from '../errors/just-us-error.js';
import type { LogLevel } from './log-level.js';
import { redactSerializedLogLine } from './redaction.js';

export type { Logger } from 'pino';

/** Where a logger created without an explicit destination writes. CLIs that print data use stderr. */
export const LOG_STREAMS = ['stdout', 'stderr'] as const;

/** One of {@link LOG_STREAMS}. */
export type LogStream = (typeof LOG_STREAMS)[number];

const LOG_STREAM_FILE_DESCRIPTORS = { stdout: 1, stderr: 2 } as const satisfies Record<
  LogStream,
  number
>;

/** Options for {@link createLogger}. Every field is optional. */
export interface CreateLoggerOptions {
  /** Default `info`; CLIs pass `env.LOG_LEVEL`. */
  readonly level?: LogLevel | undefined;
  /** Default: whether the chosen stream is a TTY. Ignored when `destination` is given. */
  readonly pretty?: boolean | undefined;
  /** Default `stdout`. `stderr` keeps stdout free for data (`lookup --json`). Ignored when `destination` is given. */
  readonly stream?: LogStream | undefined;
  /** Explicit sink (tests pass an in-memory stream). Wins over `pretty` and `stream`; always JSON. */
  readonly destination?: DestinationStream | undefined;
  /** Fields on every line, e.g. `{ component: 'ingest' }`. */
  readonly bindings?: Readonly<Record<string, unknown>> | undefined;
}

/** Plain-data form of an error, as logged under `err`. */
export interface SerializedError {
  readonly type: string;
  readonly message: string;
  readonly code?: string;
  readonly context?: Readonly<Record<string, unknown>>;
  readonly stack?: string;
  readonly cause?: SerializedError;
}

/** `type` of a {@link SerializedError} built from a thrown value that is not an Error. */
export const NON_ERROR_TYPE = 'non-error' as const;

/** Cause chains longer than this are cut (they are also how a cyclic `cause` terminates). */
const MAX_SERIALIZED_CAUSE_DEPTH = 8;

function readStringCode(error: Error): string | undefined {
  return 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

function describeNonError(value: unknown): string {
  try {
    return String(value);
  } catch {
    // e.g. Object.create(null) has no toString; fall back to the tag rather than throwing while logging.
    return Object.prototype.toString.call(value);
  }
}

function serializeErrorAtDepth(error: unknown, depth: number): SerializedError {
  if (!(error instanceof Error)) {
    return { type: NON_ERROR_TYPE, message: describeNonError(error) };
  }
  const code = readStringCode(error);
  const cause =
    error.cause !== undefined && depth < MAX_SERIALIZED_CAUSE_DEPTH
      ? serializeErrorAtDepth(error.cause, depth + 1)
      : undefined;
  return {
    type: error.name,
    message: error.message,
    ...(code === undefined ? {} : { code }),
    ...(isJustUsError(error) ? { context: error.context } : {}),
    ...(error.stack === undefined ? {} : { stack: error.stack }),
    ...(cause === undefined ? {} : { cause }),
  };
}

/**
 * `JustUsError` → `{ type, message, code, context, stack, cause }`; other Errors → `{ type, message,
 * code?, stack, cause }` (`code` when the error carries a string one, e.g. `ECONNRESET`); anything
 * else → `{ type: 'non-error', message: String(value) }`. Causes are serialised recursively.
 */
export function serializeError(error: unknown): SerializedError {
  return serializeErrorAtDepth(error, 0);
}

function isTerminal(stream: LogStream): boolean {
  return (stream === 'stderr' ? process.stderr : process.stdout).isTTY === true;
}

function createStreamDestination(stream: LogStream, pretty: boolean): DestinationStream {
  const fileDescriptor = LOG_STREAM_FILE_DESCRIPTORS[stream];
  // Both sinks are synchronous so a CLI that exits right after logging loses no lines.
  return pretty
    ? pinoPretty({ sync: true, colorize: true, destination: fileDescriptor })
    : pino.destination({ dest: fileDescriptor, sync: true });
}

/**
 * pino as {@link createLogger} configures it (numeric levels, ISO timestamps, no pid/hostname,
 * `serializers.err = serializeError`), with `streamWrite` as its `hooks.streamWrite` (undefined:
 * no hook). Internal: not exported from the package index. Only `createLogger`, which always passes
 * the redactor, and the testing-only unredacted logger in `src/testing/` call it.
 */
export function createPinoLogger(
  options: CreateLoggerOptions,
  streamWrite: ((line: string) => string) | undefined,
): Logger {
  const stream = options.stream ?? 'stdout';
  const destination =
    options.destination ?? createStreamDestination(stream, options.pretty ?? isTerminal(stream));
  const logger = pino(
    {
      level: options.level ?? 'info',
      base: null,
      timestamp: pino.stdTimeFunctions.isoTime,
      serializers: { err: serializeError },
      ...(streamWrite === undefined ? {} : { hooks: { streamWrite } }),
    },
    destination,
  );
  return options.bindings === undefined ? logger : logger.child({ ...options.bindings });
}

/**
 * pino with numeric levels, ISO timestamps, no pid/hostname (`base: null`), `serializers.err =
 * serializeError`, and `hooks.streamWrite = redactSerializedLogLine`: the one hook that sees
 * bindings, `msg` and `err` together, so no field named like an address and no street-address-shaped
 * value reaches the sink. Pretty output (pino-pretty) when the chosen stream is a TTY.
 */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
  // A wrapper, not the function itself: anything else pino might pass must never become the
  // redactor's optional work meter.
  return createPinoLogger(options, (line: string): string => redactSerializedLogLine(line));
}
