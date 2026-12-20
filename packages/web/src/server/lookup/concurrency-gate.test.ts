import { describe, expect, it } from 'vitest';
import { createConcurrencyGate } from './concurrency-gate.js';
import { LOOKUP_SETTINGS } from './lookup-settings.js';

describe('createConcurrencyGate', () => {
  it('lets 8 in and refuses the 9th', () => {
    const gate = createConcurrencyGate(LOOKUP_SETTINGS.maxConcurrentLookups);
    const releases = Array.from({ length: 8 }, () => gate.tryEnter());
    expect(releases.every((release) => release !== undefined)).toBe(true);
    expect(gate.inFlight()).toBe(8);
    expect(gate.tryEnter()).toBeUndefined();
  });

  it('frees a slot on release, and a second release of one entry frees nothing more', () => {
    const gate = createConcurrencyGate(2);
    const first = gate.tryEnter();
    gate.tryEnter();
    expect(gate.tryEnter()).toBeUndefined();
    first?.();
    first?.();
    expect(gate.inFlight()).toBe(1);
    expect(gate.tryEnter()).toBeDefined();
    expect(gate.tryEnter()).toBeUndefined();
  });

  it('refuses a cap below one', () => {
    expect(() => createConcurrencyGate(0)).toThrow(RangeError);
  });
});
