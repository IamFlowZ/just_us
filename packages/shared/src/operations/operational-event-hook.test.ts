import { describe, expect, it } from 'vitest';
import type { OperationalEvent, OperationalEventInput } from './operational-event.js';
import { createOperationalEventHook } from './operational-event-hook.js';

const INPUT: OperationalEventInput = {
  kind: 'menu-unavailable',
  severity: 'critical',
  source: 'senate.gov',
  subject: 'menu 119-2',
  summary: 'the menu is not found',
};

describe('createOperationalEventHook', () => {
  it('stamps from the injected clock and hands the same frozen event to every sink in order', () => {
    const seen: (readonly [string, OperationalEvent])[] = [];
    const hook = createOperationalEventHook({
      clock: { now: () => Date.parse('2026-10-03T12:00:00.000Z') },
      sinks: [(event) => void seen.push(['a', event]), (event) => void seen.push(['b', event])],
    });
    const event = hook.emit(INPUT);
    expect(event.occurredAt).toBe('2026-10-03T12:00:00.000Z');
    expect(seen.map(([name]) => name)).toEqual(['a', 'b']);
    expect(seen.every(([, received]) => received === event)).toBe(true);
    expect(Object.isFrozen(event)).toBe(true);
  });

  it('refuses an empty sink list', () => {
    expect(() => createOperationalEventHook({ sinks: [] })).toThrow(RangeError);
  });

  it('propagates a throwing sink and skips later sinks', () => {
    let later = 0;
    const hook = createOperationalEventHook({
      sinks: [
        () => {
          throw new Error('sink bug');
        },
        () => {
          later += 1;
        },
      ],
    });
    expect(() => hook.emit(INPUT)).toThrow('sink bug');
    expect(later).toBe(0);
  });

  it('throws a RangeError for an invalid event before any sink runs', () => {
    let calls = 0;
    const hook = createOperationalEventHook({
      sinks: [
        () => {
          calls += 1;
        },
      ],
    });
    expect(() => hook.emit({ ...INPUT, kind: 'Not_Kebab' })).toThrow(RangeError);
    expect(calls).toBe(0);
  });
});
