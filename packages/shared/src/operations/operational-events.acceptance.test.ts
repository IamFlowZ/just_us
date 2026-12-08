import { describe, expect, it, vi } from 'vitest';
import { logCapture } from '../http/testing/fake-http.js';
import { STATEHOUSE_ADDRESS } from '../http/testing/research-samples.js';
import {
  createLoggingOperationalEventSink,
  createOperationalEvent,
  createOperationalEventHook,
  createRecordingOperationalEventSink,
  OPERATIONAL_EVENT_KIND_PATTERN,
  OPERATIONAL_EVENT_LOG_MESSAGE,
  type OperationalEventInput,
} from '../index.js';
import { createLogger } from '../logging/create-logger.js';

/**
 * M1-12 AC8, from the card and the design's public interface: the shared operational-event hook.
 * Synchronous sinks, address-scrubbed frozen events, a logging sink whose line shape alert rules
 * match on.
 */

const NOW = Date.parse('2026-10-03T12:00:00.000Z');
const clock = { now: (): number => NOW };

function input(overrides: Partial<OperationalEventInput> = {}): OperationalEventInput {
  return {
    kind: 'menu-lost-votes',
    severity: 'warning',
    source: 'senate.gov',
    subject: 'menu 119-2',
    summary: 'Senate menu 119-2 refused (empty-menu)',
    context: { scope: 'senate:votes:119-2', storedLiveVotes: 412 },
    ...overrides,
  };
}

describe('hook: synchronous fan-out', () => {
  it('emit returns the event and has called every sink, in order, before it returns', () => {
    const calls: string[] = [];
    const hook = createOperationalEventHook({
      clock,
      sinks: [() => void calls.push('first'), () => void calls.push('second')],
    });
    const event = hook.emit(input());
    expect(calls).toEqual(['first', 'second']);
    expect(event).toMatchObject({
      kind: 'menu-lost-votes',
      occurredAt: '2026-10-03T12:00:00.000Z',
    });
  });

  it('every sink receives the very same frozen event that emit returns', () => {
    const received: unknown[] = [];
    const hook = createOperationalEventHook({
      clock,
      sinks: [(event) => void received.push(event), (event) => void received.push(event)],
    });
    const event = hook.emit(input());
    expect(received).toHaveLength(2);
    expect(received[0]).toBe(event);
    expect(received[1]).toBe(event);
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.context)).toBe(true);
  });

  it('a throwing sink propagates out of emit and later sinks are not called (design rule: a sink that throws is a bug)', () => {
    const later = vi.fn();
    const boom = new Error('sink bug');
    const hook = createOperationalEventHook({
      clock,
      sinks: [
        () => {
          throw boom;
        },
        later,
      ],
    });
    expect(() => hook.emit(input())).toThrow(boom);
    expect(later).not.toHaveBeenCalled();
  });

  it('an earlier sink has already seen the event when a later one throws (no rollback, no swallowing)', () => {
    const recorder = createRecordingOperationalEventSink();
    const hook = createOperationalEventHook({
      clock,
      sinks: [
        recorder.sink,
        () => {
          throw new Error('second sink');
        },
      ],
    });
    expect(() => hook.emit(input())).toThrow('second sink');
    expect(recorder.events()).toHaveLength(1);
  });

  it('no sinks is a programmer error: RangeError at creation', () => {
    expect(() => createOperationalEventHook({ sinks: [] })).toThrow(RangeError);
  });

  it('the hook keeps its own copy of the sink list', () => {
    const sinks = [vi.fn()];
    const hook = createOperationalEventHook({ clock, sinks });
    sinks.push(vi.fn());
    hook.emit(input());
    expect(sinks[0]).toHaveBeenCalledTimes(1);
    expect(sinks[1]).not.toHaveBeenCalled();
  });

  it('occurredAt follows the injected clock on every emit', () => {
    let current = NOW;
    const recorder = createRecordingOperationalEventSink();
    const hook = createOperationalEventHook({
      clock: { now: () => current },
      sinks: [recorder.sink],
    });
    hook.emit(input());
    current += 90_000;
    hook.emit(input());
    expect(recorder.events().map((event) => event.occurredAt)).toEqual([
      '2026-10-03T12:00:00.000Z',
      '2026-10-03T12:01:30.000Z',
    ]);
  });

  it('a clock that is not a finite instant is rejected instead of emitting a nonsense timestamp', () => {
    const hook = createOperationalEventHook({
      clock: { now: () => Number.NaN },
      sinks: [vi.fn()],
    });
    expect(() => hook.emit(input())).toThrow(RangeError);
  });
});

describe('logging sink: the line shape a log-based alert rule matches', () => {
  function logged(severity: 'warning' | 'critical') {
    const capture = logCapture();
    const logger = createLogger({ level: 'debug', destination: capture.destination });
    const hook = createOperationalEventHook({
      clock,
      sinks: [createLoggingOperationalEventSink(logger)],
    });
    const event = hook.emit(input({ severity }));
    return { lines: capture.records(), event };
  }

  it('warning logs one line at warn (40) with msg "operational event" and the event under operationalEvent', () => {
    const { lines, event } = logged('warning');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 40, msg: 'operational event' });
    expect(lines[0]?.msg).toBe(OPERATIONAL_EVENT_LOG_MESSAGE);
    expect(lines[0]?.['operationalEvent']).toEqual(JSON.parse(JSON.stringify(event)));
  });

  it('critical logs one line at error (50)', () => {
    const { lines } = logged('critical');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 50, msg: 'operational event' });
    expect(lines[0]?.['operationalEvent']).toMatchObject({
      severity: 'critical',
      kind: 'menu-lost-votes',
    });
  });

  it('is not suppressed at the default warn log level, and silent loggers drop it without throwing', () => {
    const capture = logCapture();
    const warnLogger = createLogger({ level: 'warn', destination: capture.destination });
    createLoggingOperationalEventSink(warnLogger)(createOperationalEvent(input(), NOW));
    expect(capture.records()).toHaveLength(1);
    const silent = createLogger({ level: 'silent', destination: capture.destination });
    expect(() =>
      createLoggingOperationalEventSink(silent)(createOperationalEvent(input(), NOW)),
    ).not.toThrow();
  });

  it('the logger is not asked to do I/O beyond one synchronous write per event', () => {
    const writes: string[] = [];
    const logger = createLogger({
      level: 'debug',
      destination: { write: (line: string) => void writes.push(line) },
    });
    const hook = createOperationalEventHook({
      clock,
      sinks: [createLoggingOperationalEventSink(logger)],
    });
    hook.emit(input());
    expect(writes).toHaveLength(1);
  });
});

describe('recording sink', () => {
  it('returns frozen snapshots, oldest first, that later events do not change', () => {
    const recorder = createRecordingOperationalEventSink();
    const hook = createOperationalEventHook({ clock, sinks: [recorder.sink] });
    hook.emit(input({ subject: 'one' }));
    const snapshot = recorder.events();
    hook.emit(input({ subject: 'two' }));
    expect(snapshot.map((event) => event.subject)).toEqual(['one']);
    expect(recorder.events().map((event) => event.subject)).toEqual(['one', 'two']);
    expect(Object.isFrozen(snapshot)).toBe(true);
  });
});

describe('event validation and scrubbing', () => {
  it.each([
    ['Menu'],
    ['menu_lost'],
    ['-x'],
    ['x-'],
    ['x--y'],
    ['1x'],
    [''],
    ['menu lost'],
    ['MENU-LOST'],
  ])('rejects the kind %j', (kind) => {
    expect(() => createOperationalEvent(input({ kind }), NOW)).toThrow(RangeError);
    expect(OPERATIONAL_EVENT_KIND_PATTERN.test(kind)).toBe(false);
  });

  it.each(['menu-lost-votes', 'menu-unavailable', 'watermark-hold-expired', 'a', 'a1-b2'])(
    'accepts the kind %j',
    (kind) => {
      expect(() => createOperationalEvent(input({ kind }), NOW)).not.toThrow();
    },
  );

  it('reports every problem at once, naming each field', () => {
    let message = '';
    try {
      createOperationalEvent(
        input({ kind: 'Bad', severity: 'fatal' as never, source: ' ', subject: '', summary: '\t' }),
        Number.NaN,
      );
    } catch (error) {
      message = (error as Error).message;
    }
    for (const word of ['kind', 'severity', 'source', 'subject', 'summary', 'occurredAt']) {
      expect(message, word).toContain(word);
    }
  });

  class Marker {
    readonly value = 1;
  }
  it.each([
    ['a Date', { when: new Date(NOW) }],
    ['a Map', { table: new Map([['a', 1]]) }],
    ['a Set', { members: new Set([1]) }],
    ['a class instance', { marker: new Marker() }],
    ['a function', { callback: () => 1 }],
    ['a symbol', { tag: Symbol('x') }],
    ['a bigint', { big: 10n }],
    ['NaN', { ratio: Number.NaN }],
    ['Infinity', { ratio: Number.POSITIVE_INFINITY }],
    ['a Date nested in an object', { outer: { when: new Date(NOW) } }],
    ['a Map nested in an array', { list: [1, new Map()] }],
    ['an Error', { failure: new Error('x') }],
    ['a URL', { link: new URL('https://www.senate.gov/x') }],
  ])('context rejects %s with a RangeError', (_name, context) => {
    expect(() => createOperationalEvent(input({ context }), NOW)).toThrow(RangeError);
  });

  it.each([
    ['an array', [1, 2]],
    ['a string', 'x'],
    ['a Date', new Date(NOW)],
    ['a Map', new Map()],
    ['null', null],
  ])('context itself must be a plain object, not %s', (_name, context) => {
    expect(() => createOperationalEvent(input({ context: context as never }), NOW)).toThrow(
      RangeError,
    );
  });

  it('accepts plain data: nested objects and arrays, null, booleans, numbers, ISO strings, a null-prototype object', () => {
    const bare = Object.create(null) as Record<string, unknown>;
    bare['inner'] = 'ok';
    const event = createOperationalEvent(
      input({
        context: {
          counts: { a: 1, b: [1, 2, { c: null }] },
          flag: true,
          at: '2026-10-03T12:00:00.000Z',
          bare,
          nothing: undefined,
        },
      }),
      NOW,
    );
    expect(event.context).toMatchObject({ counts: { a: 1 }, flag: true, bare: { inner: 'ok' } });
  });

  it('an omitted context becomes an empty frozen object', () => {
    const event = createOperationalEvent({ ...input(), context: undefined }, NOW);
    expect(event.context).toEqual({});
    expect(Object.isFrozen(event.context)).toBe(true);
  });

  it('does not freeze or mutate the caller input', () => {
    const context = { nested: { count: 1 } };
    const original = input({ context });
    createOperationalEvent(original, NOW);
    expect(Object.isFrozen(context)).toBe(false);
    expect(Object.isFrozen(context.nested)).toBe(false);
    context.nested.count = 2;
    expect(context.nested.count).toBe(2);
  });

  it('a street address in source, subject or summary is replaced by the placeholder', () => {
    const event = createOperationalEvent(
      input({
        source: `senate.gov (resident at ${STATEHOUSE_ADDRESS})`,
        subject: `menu for ${STATEHOUSE_ADDRESS}`,
        summary: `Refused after a lookup for ${STATEHOUSE_ADDRESS}; run again`,
      }),
      NOW,
    );
    for (const text of [event.source, event.subject, event.summary]) {
      expect(text).not.toContain('Washington');
      expect(text).not.toContain('46204');
      expect(text).toContain('[redacted-address]');
    }
  });

  it('location keys are dropped from the context and addresses inside string values are scrubbed', () => {
    const event = createOperationalEvent(
      input({
        context: {
          address: STATEHOUSE_ADDRESS,
          zip: '46204',
          homeZipCode: '46204',
          coordinates: { x: 1, y: 2 },
          note: `lookup of ${STATEHOUSE_ADDRESS} failed`,
          deeper: { street: '200 W Washington St', keep: 'yes' },
        },
      }),
      NOW,
    );
    const serialised = JSON.stringify(event);
    expect(serialised).not.toContain('Washington');
    expect(serialised).not.toContain('46204');
    expect(event.context).not.toHaveProperty('address');
    expect(event.context).not.toHaveProperty('zip');
    expect(event.context).toHaveProperty('deeper.keep', 'yes');
  });

  it('values nested beyond the redaction depth are replaced, never passed through unscanned', () => {
    let deep: Record<string, unknown> = { leaf: STATEHOUSE_ADDRESS };
    for (let level = 0; level < 30; level += 1) {
      deep = { next: deep };
    }
    const event = createOperationalEvent(input({ context: deep }), NOW);
    expect(JSON.stringify(event)).not.toContain('Washington');
  });

  it('a self-referencing context neither hangs nor leaks (rejected or truncated)', () => {
    const cyclic: Record<string, unknown> = { scope: 'x' };
    cyclic['self'] = cyclic;
    let outcome: 'threw' | 'returned' = 'returned';
    let serialised = '';
    try {
      serialised = JSON.stringify(createOperationalEvent(input({ context: cyclic }), NOW));
    } catch {
      outcome = 'threw';
    }
    expect(['threw', 'returned']).toContain(outcome);
    expect(serialised.length).toBeLessThan(200_000);
  });

  it('the event is deep-frozen: nested context cannot be modified', () => {
    const event = createOperationalEvent(input({ context: { nested: { items: [1, 2] } } }), NOW);
    const nested = event.context['nested'] as { items: number[] };
    expect(Object.isFrozen(nested)).toBe(true);
    expect(Object.isFrozen(nested.items)).toBe(true);
    expect(() => {
      nested.items.push(3);
    }).toThrow(TypeError);
  });
});
