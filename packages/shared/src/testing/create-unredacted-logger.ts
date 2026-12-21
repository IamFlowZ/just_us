import type { DestinationStream, Logger } from 'pino';
import { createPinoLogger } from '../logging/create-logger.js';
import type { LogLevel } from '../logging/log-level.js';

/** `createLogger`'s options, minus everything that could choose a real stream. */
export interface UnredactedLoggerOptions {
  /** Required: an in-memory sink. There is no stream or pretty option, so stdout and stderr are unreachable. */
  readonly destination: DestinationStream;
  readonly level?: LogLevel | undefined;
  readonly bindings?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Testing only: `createLogger`'s configuration without `hooks.streamWrite`, so a test reads what the
 * code wrote before the redaction safety net, and can assert the controls (what the code chooses to
 * log) rather than the net. Requires an in-memory destination: it can never write to stdout or
 * stderr. Only test files and `src/testing/` directories may name it
 * (`unredacted-logger-usage.test.ts`).
 */
export function createUnredactedLogger(options: UnredactedLoggerOptions): Logger {
  // The type already requires it; checked at run time too, because without a destination pino
  // would fall back to stdout, the one thing this logger must never reach.
  if (typeof options.destination?.write !== 'function') {
    throw new TypeError(
      'createUnredactedLogger needs an in-memory destination with a write method',
    );
  }
  return createPinoLogger(
    { destination: options.destination, level: options.level, bindings: options.bindings },
    undefined,
  );
}
