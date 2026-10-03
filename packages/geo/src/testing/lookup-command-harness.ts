/**
 * Runs `runLookupCommand` with everything it prints captured: stdout, stderr, and every log line
 * (at trace, so the HTTP client's own lines are included). The no-leak tests inspect all three.
 */
import type { DatabaseExecutor } from '@just-us/db';
import { createHttpClient, createLogger, type FetchFunction, instantClock } from '@just-us/shared';
import { NO_MATCH_GUIDANCE_EXAMPLES, renderMissText } from '../command/render-lookup-report.js';
import {
  LOOKUP_FAILED_MESSAGE,
  LOOKUP_FINISHED_MESSAGE,
  type LookupCommandDependencies,
} from '../command/run-lookup-command.js';
import { CASCADE_BENCHMARKS } from '../districts/benchmark-cascade.js';

/** Everything one harness has captured so far. */
export interface CapturedCommandOutput {
  readonly stdout: () => string;
  readonly stderr: () => string;
  /** Every log line, parsed. */
  readonly logRecords: () => ReadonlyArray<Readonly<Record<string, unknown>>>;
  /** Every log line as written, except that `time` is the harness's frozen clock. */
  readonly rawLog: () => string;
}

/** Dependencies for runLookupCommand plus what they captured. */
export interface LookupCommandHarness {
  readonly dependencies: LookupCommandDependencies;
  readonly output: CapturedCommandOutput;
}

/**
 * pino's envelope `time` field. Every line starts `{"level":N,"time":"…"`, so the first match is
 * always the envelope's, never a field the code logged.
 */
const LOG_TIME_FIELD_PATTERN = /"time":"[^"]*"/;

/**
 * A harness whose HTTP client answers from `fetch` and whose clock is frozen at `now`. createLogger
 * stamps `time` from the wall clock, so the log sink rewrites it to `now`: a wall-clock time such as
 * …:39.765 would otherwise put a coordinate-shaped digit run into the log the leak scans read.
 */
export function createLookupCommandHarness(input: {
  readonly fetch: FetchFunction;
  readonly db: DatabaseExecutor;
  readonly now: number;
}): LookupCommandHarness {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const logLines: string[] = [];
  const frozenTimeField = `"time":"${new Date(input.now).toISOString()}"`;
  const logger = createLogger({
    level: 'trace',
    destination: {
      // A replacer function, so nothing in the replacement is read as a `$` pattern.
      write: (line: string): void =>
        void logLines.push(line.replace(LOG_TIME_FIELD_PATTERN, () => frozenTimeField)),
    },
    bindings: { component: 'lookup' },
  });
  const http = createHttpClient({ fetch: input.fetch, clock: instantClock(input.now), logger });
  return {
    dependencies: {
      http,
      db: input.db,
      clock: { now: () => input.now },
      logger,
      writeStdout: (text: string): void => void stdout.push(text),
      writeStderr: (text: string): void => void stderr.push(text),
    },
    output: {
      stdout: () => stdout.join(''),
      stderr: () => stderr.join(''),
      logRecords: () =>
        logLines.map((line): Readonly<Record<string, unknown>> => {
          const parsed: unknown = JSON.parse(line);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error('A log line is not a JSON object');
          }
          return Object.fromEntries(Object.entries(parsed));
        }),
      rawLog: () => logLines.join(''),
    },
  };
}

/** Log keys the no-leak tests reject: the design's pattern, applied to every key at any depth. */
export const LOCATION_LOG_KEY_PATTERN = /address|street|zip|lat|lng|coord/i;

/**
 * Keys the design itself prescribes that contain a location word's letters inside an unrelated
 * word: "legis-lat-orCount" (the resolved log line) and "vio-lat-ion" (the contract error's
 * context). Each entry is a deliberate decision; any other key matching LOCATION_LOG_KEY_PATTERN
 * fails the no-leak tests.
 */
export const LOG_KEYS_ALLOWED_DESPITE_PATTERN: ReadonlySet<string> = new Set([
  'legislatorCount',
  'violation',
]);

/** Every key, at any depth, of parsed log records that looks like it could hold a location. */
export function findLocationLogKeys(value: unknown): ReadonlyArray<string> {
  if (Array.isArray(value)) {
    return value.flatMap(findLocationLogKeys);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, child]) => [
      ...(LOCATION_LOG_KEY_PATTERN.test(key) && !LOG_KEYS_ALLOWED_DESPITE_PATTERN.has(key)
        ? [key]
        : []),
      ...findLocationLogKeys(child),
    ]);
  }
  return [];
}

/**
 * `text` without the no-match guidance's fixed public examples (NO_MATCH_GUIDANCE_EXAMPLES: the
 * Statehouse address and corner), wherever they stand. Only for scans of rendered miss text, where
 * the guidance itself is what is scanned. Command-level stderr scans use withoutNoMatchGuidance:
 * the Statehouse test input equals one example, so removing the strings alone would also erase an
 * echo of the input.
 */
export function withoutGuidanceExamples(text: string): string {
  return NO_MATCH_GUIDANCE_EXAMPLES.reduce(
    (remaining, example) => remaining.replaceAll(example, ''),
    text,
  );
}

/**
 * The no-match guidance exactly as the CLI prints it: the cascade's only no-match has searched both
 * address lists (CASCADE_BENCHMARKS).
 */
const PRINTED_NO_MATCH_GUIDANCE = renderMissText({
  kind: 'no-match',
  benchmarksTried: CASCADE_BENCHMARKS,
});

/**
 * `stderr` without the no-match guidance, removed only whole and exactly as the CLI prints it. The
 * guidance quotes two public examples, one of them the Statehouse fixture's input, so command-level
 * leak scans of stderr remove it first. They never remove the example strings on their own: an echo
 * of the input anywhere else in stderr is still caught, and so is a guidance paragraph with anything
 * inserted into it, which no longer matches and keeps its examples.
 */
export function withoutNoMatchGuidance(stderr: string): string {
  return stderr.replaceAll(PRINTED_NO_MATCH_GUIDANCE, '');
}

/** The fragments of `text` (lower-cased) from `forbidden` (lower-cased) that it contains. */
export function findForbiddenFragments(
  text: string,
  forbidden: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const haystack = text.toLowerCase();
  return forbidden.filter((fragment) => haystack.includes(fragment.toLowerCase()));
}

/** The `msg` of a parsed log line. */
const MESSAGE_KEY = 'msg';

/** The parsed log lines whose message is `message`. */
export function logRecordsWithMessage(
  output: CapturedCommandOutput,
  message: string,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
  return output.logRecords().filter((record) => record[MESSAGE_KEY] === message);
}

/**
 * The command's own log lines, finished or failed. The HTTP client logs too, and its retry
 * warning also has an `outcome` key, so lines are told apart by message.
 */
export function commandLogRecords(
  output: CapturedCommandOutput,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
  const ownMessages: ReadonlySet<unknown> = new Set([
    LOOKUP_FINISHED_MESSAGE,
    LOOKUP_FAILED_MESSAGE,
  ]);
  return output.logRecords().filter((record) => ownMessages.has(record[MESSAGE_KEY]));
}
