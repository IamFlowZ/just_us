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
 * Logs each event as `{ operationalEvent: event }` with OPERATIONAL_EVENT_LOG_MESSAGE: at warn for
 * 'warning' and at error for 'critical'. The logger's redaction still applies.
 */
export function createLoggingOperationalEventSink(logger: Logger): OperationalEventSink {
  return (event: OperationalEvent): void => {
    switch (event.severity) {
      case 'warning':
        logger.warn({ operationalEvent: event }, OPERATIONAL_EVENT_LOG_MESSAGE);
        return;
      case 'critical':
        logger.error({ operationalEvent: event }, OPERATIONAL_EVENT_LOG_MESSAGE);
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
