/**
 * Runs `runLookupCommand` with everything it prints captured: stdout, stderr, and every log line
 * (at trace, so the HTTP client's own lines are included). The no-leak tests inspect all three.
 *
 * The log lines are captured before the redaction safety net (M1-11): the logger is
 * `createUnredactedLogger`, so the no-leak scans prove the controls (what the code chooses to log),
 * and {@link findSafetyNetChanges} proves that the net would have had nothing to do.
 */
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseExecutor } from '@just-us/db';
import {
  createHttpClient,
  type FetchFunction,
  instantClock,
  isLocationKey,
  redactSerializedLogLine,
  scrubStreetAddresses,
} from '@just-us/shared';
import { createUnredactedLogger } from '@just-us/shared/testing';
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
  /** The same lines one by one, as written (time frozen), for {@link findSafetyNetChanges}. */
  readonly logLines: () => ReadonlyArray<string>;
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
 * A harness whose HTTP client answers from `fetch` and whose clock is frozen at `now`. The logger
 * stamps `time` from the wall clock, so the log sink rewrites it to `now`: a wall-clock time such as
 * …:39.765 would otherwise put a coordinate-shaped digit run into the log the leak scans read. The
 * logger has createLogger's configuration without the redaction hook (`createUnredactedLogger`).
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
  const logger = createUnredactedLogger({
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
      logLines: () => [...logLines],
    },
  };
}

/**
 * Every key, at any depth, of parsed log records that the logger's key rule drops
 * (`isLocationKey` from `@just-us/shared`, imported rather than duplicated, so the harness enforces
 * exactly what production drops).
 */
export function findLocationLogKeys(value: unknown): ReadonlyArray<string> {
  if (Array.isArray(value)) {
    return value.flatMap(findLocationLogKeys);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, child]) => [
      ...(isLocationKey(key) ? [key] : []),
      ...findLocationLogKeys(child),
    ]);
  }
  return [];
}

/** Why a captured log line would not pass the safety net unchanged. Never carries a value. */
export type SafetyNetChange =
  | { readonly lineIndex: number; readonly kind: 'location-key'; readonly keyPath: string }
  | { readonly lineIndex: number; readonly kind: 'address-shaped-key'; readonly keyPath: string }
  | { readonly lineIndex: number; readonly kind: 'value-scrubbed' };

/** Separates the keys of a {@link SafetyNetChange} key path (`err.context.zip5`). */
const KEY_PATH_SEPARATOR = '.';

/** Every key at any depth that the net would drop or rewrite, with its path. */
function keyLevelChanges(
  value: unknown,
  lineIndex: number,
  parentPath: string,
): ReadonlyArray<SafetyNetChange> {
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown, index) =>
      keyLevelChanges(item, lineIndex, `${parentPath}[${index}]`),
    );
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]): ReadonlyArray<SafetyNetChange> => {
    const keyPath = parentPath === '' ? key : `${parentPath}${KEY_PATH_SEPARATOR}${key}`;
    if (isLocationKey(key)) {
      // The net drops the key and everything under it, so nothing below is read.
      return [{ lineIndex, kind: 'location-key', keyPath }];
    }
    const own: ReadonlyArray<SafetyNetChange> =
      scrubStreetAddresses(key) === key ? [] : [{ lineIndex, kind: 'address-shaped-key', keyPath }];
    return [...own, ...keyLevelChanges(child, lineIndex, keyPath)];
  });
}

/**
 * For each line: every key at any depth that isLocationKey() (`location-key`) or that
 * scrubStreetAddresses() changes (`address-shaped-key`) is reported, and that line skips the value
 * comparison, because redaction is not idempotent on keys. Every other line must satisfy
 * deepEqual(JSON.parse(redactSerializedLogLine(line)), JSON.parse(line)), else `value-scrubbed`.
 * Lines are compared as parsed values, not bytes: re-serialisation can reorder integer-like keys
 * and collapse pino's duplicate keys without any redaction. No line is skipped silently: a
 * key-level problem is itself a reported change. Values the HTTP client has already scrubbed carry
 * the placeholder, which scrubs to itself, so those lines pass.
 */
export function findSafetyNetChanges(lines: ReadonlyArray<string>): ReadonlyArray<SafetyNetChange> {
  return lines.flatMap((line, lineIndex): ReadonlyArray<SafetyNetChange> => {
    const parsed: unknown = JSON.parse(line);
    const keyChanges = keyLevelChanges(parsed, lineIndex, '');
    if (keyChanges.length > 0) {
      return keyChanges;
    }
    const redacted: unknown = JSON.parse(redactSerializedLogLine(line));
    return isDeepStrictEqual(redacted, parsed) ? [] : [{ lineIndex, kind: 'value-scrubbed' }];
  });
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
