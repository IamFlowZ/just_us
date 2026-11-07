/**
 * Where operational events go in M1 (gate-1 Q2): structured log lines, and an in-memory record for
 * run reports, QA and tests. Email or webhook delivery comes with hosting (M5) as another sink.
 */
import type { Logger } from 'pino';
import { assertNever } from '../assert-never.js';
import type { OperationalEvent } from './operational-event.js';
import type { OperationalEventSink } from './operational-event-hook.js';

/** The `msg` of every operational-event log line: the one string a log-based alert rule matches. */
export const OPERATIONAL_EVENT_LOG_MESSAGE = 'operational event' as const;

/**
 * The logger for one event's line: when its context names a string `scope` and the logger does not
 * already bind one, a child carrying it, so the line has `scope` at the top level (design §4.8) and a
 * log rule can filter by scope without opening the event.
 */
function loggerFor(logger: Logger, event: OperationalEvent): Logger {
  const scope = event.context['scope'];
  return typeof scope === 'string' && logger.bindings()['scope'] === undefined
    ? logger.child({ scope })
    : logger;
}

/**
 * Logs each event as `{ operationalEvent: event }` with OPERATIONAL_EVENT_LOG_MESSAGE: at warn for
 * 'warning' and at error for 'critical', with the context's `scope` also at the top level. The
 * logger's redaction still applies.
 */
export function createLoggingOperationalEventSink(logger: Logger): OperationalEventSink {
  return (event: OperationalEvent): void => {
    const target = loggerFor(logger, event);
    switch (event.severity) {
      case 'warning':
        target.warn({ operationalEvent: event }, OPERATIONAL_EVENT_LOG_MESSAGE);
        return;
      case 'critical':
        target.error({ operationalEvent: event }, OPERATIONAL_EVENT_LOG_MESSAGE);
        return;
      default:
        assertNever(event.severity, 'Unknown operational event severity');
    }
  };
}

/** Keeps every event in memory, in order: for run reports, QA and tests. */
export interface RecordingOperationalEventSink {
  readonly sink: OperationalEventSink;
  /** A frozen snapshot, oldest first. */
  readonly events: () => readonly OperationalEvent[];
}

/** Creates an empty recorder. Its list is the only mutable state, private to this closure. */
export function createRecordingOperationalEventSink(): RecordingOperationalEventSink {
  const recorded: OperationalEvent[] = [];
  return Object.freeze({
    sink: (event: OperationalEvent): void => {
      recorded.push(event);
    },
    events: (): readonly OperationalEvent[] => Object.freeze([...recorded]),
  });
}
