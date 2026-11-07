import { describe, expect, it } from 'vitest';
import { logCapture } from '../http/testing/fake-http.js';
import { STATEHOUSE_ADDRESS } from '../http/testing/research-samples.js';
import { createLogger } from '../logging/create-logger.js';
import { createOperationalEvent, type OperationalEventInput } from './operational-event.js';
import {
  createLoggingOperationalEventSink,
  createRecordingOperationalEventSink,
  OPERATIONAL_EVENT_LOG_MESSAGE,
} from './operational-event-sinks.js';

const AT = Date.parse('2026-10-03T12:00:00.000Z');
const BASE: OperationalEventInput = {
  kind: 'menu-lost-votes',
  severity: 'warning',
  source: 'senate.gov',
  subject: 'menu 119-2',
  summary: 'refused',
  context: { scope: 'senate:votes:119-2' },
};

describe('createLoggingOperationalEventSink', () => {
  it('logs warnings at 40 and critical events at 50 under one message', () => {
    const logs = logCapture();
    const sink = createLoggingOperationalEventSink(
      createLogger({ destination: logs.destination, level: 'trace' }),
    );
    const warning = createOperationalEvent(BASE, AT);
    const critical = createOperationalEvent({ ...BASE, severity: 'critical' }, AT);
    sink(warning);
    sink(critical);
    expect(logs.records()).toEqual([
      expect.objectContaining({
        level: 40,
        msg: OPERATIONAL_EVENT_LOG_MESSAGE,
        operationalEvent: warning,
      }),
      expect.objectContaining({ level: 50, msg: 'operational event', operationalEvent: critical }),
    ]);
  });

  it('still runs the logger redaction', () => {
    const logs = logCapture();
    const sink = createLoggingOperationalEventSink(
      createLogger({ destination: logs.destination, level: 'warn' }),
    );
    // A hand-built event that skipped createOperationalEvent: the logger is the last line of defence.
    sink({ ...createOperationalEvent(BASE, AT), summary: `at ${STATEHOUSE_ADDRESS}` });
    expect(logs.raw()).not.toContain('Washington');
  });
});

describe('createLoggingOperationalEventSink: scope at the top level (§4.8)', () => {
  it('lifts a string context.scope to the line, once, and leaves the event intact', () => {
    const logs = logCapture();
    const sink = createLoggingOperationalEventSink(
      createLogger({ destination: logs.destination, level: 'warn' }),
    );
    const event = createOperationalEvent(BASE, AT);
    sink(event);
    expect(logs.records()).toEqual([
      expect.objectContaining({ scope: 'senate:votes:119-2', operationalEvent: event }),
    ]);
    expect(logs.raw().match(/"scope":/g)).toHaveLength(2); // the line's and the event context's
  });

  it('does not duplicate a scope the logger already binds, and adds none without a string scope', () => {
    const logs = logCapture();
    const logger = createLogger({ destination: logs.destination, level: 'warn' });
    createLoggingOperationalEventSink(logger.child({ scope: 'bound' }))(
      createOperationalEvent(BASE, AT),
    );
    createLoggingOperationalEventSink(logger)(
      createOperationalEvent({ ...BASE, context: { scope: 7 } }, AT),
    );
    const [bound, numeric] = logs.records();
    expect(bound?.['scope']).toBe('bound');
    expect(
      logs
        .raw()
        .split('\n')[0]
        ?.match(/"scope":"bound"/g),
    ).toHaveLength(1);
    expect(numeric).not.toHaveProperty('scope');
  });
});

describe('createRecordingOperationalEventSink', () => {
  it('keeps events in order and returns frozen snapshots', () => {
    const recorder = createRecordingOperationalEventSink();
    expect(recorder.events()).toEqual([]);
    const first = createOperationalEvent(BASE, AT);
    const second = createOperationalEvent({ ...BASE, subject: 'menu 119-1' }, AT);
    recorder.sink(first);
    const snapshot = recorder.events();
    recorder.sink(second);
    expect(snapshot).toEqual([first]);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(recorder.events()).toEqual([first, second]);
  });
});
