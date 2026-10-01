import { describe, expect, it } from 'vitest';
import { hasExplicitOffset, parseOpenStatesInstant } from './instants.js';

describe('parseOpenStatesInstant', () => {
  it('truncates microseconds to milliseconds and normalises to UTC', () => {
    expect(parseOpenStatesInstant('2026-02-27T19:43:22.123456+00:00')).toEqual({
      ok: true,
      value: '2026-02-27T19:43:22.123Z',
    });
    // Recorded values: Andrea Hunley's updated_at and the jurisdiction's latest_bill_update.
    expect(parseOpenStatesInstant('2026-01-31T00:41:38.808046+00:00')).toEqual({
      ok: true,
      value: '2026-01-31T00:41:38.808Z',
    });
    expect(parseOpenStatesInstant('2026-09-27T11:18:12.588913+00:00')).toEqual({
      ok: true,
      value: '2026-09-27T11:18:12.588Z',
    });
  });

  it('reads Indianapolis offsets (vote start dates) as the instant they denote', () => {
    expect(parseOpenStatesInstant('2026-02-24T11:35:46-05:00')).toEqual({
      ok: true,
      value: '2026-02-24T16:35:46.000Z',
    });
  });

  it('reads naive values (the bulk README Generated At) as UTC, with a space or a T', () => {
    expect(parseOpenStatesInstant('2026-09-27 23:05:57.623328')).toEqual({
      ok: true,
      value: '2026-09-27T23:05:57.623Z',
    });
    expect(parseOpenStatesInstant('2026-09-27T23:05')).toEqual({
      ok: true,
      value: '2026-09-27T23:05:00.000Z',
    });
  });

  it('accepts compact and hours-only offsets and Z', () => {
    expect(parseOpenStatesInstant('2026-02-24T11:35:46-0500')).toEqual({
      ok: true,
      value: '2026-02-24T16:35:46.000Z',
    });
    expect(parseOpenStatesInstant('2026-02-24T11:35:46+05')).toEqual({
      ok: true,
      value: '2026-02-24T06:35:46.000Z',
    });
    expect(parseOpenStatesInstant('2026-02-24T11:35:46z')).toEqual({
      ok: true,
      value: '2026-02-24T11:35:46.000Z',
    });
  });

  it('rejects anything that is not an ISO date-time', () => {
    for (const value of [
      '',
      '2026-02-24',
      'yesterday',
      '2026-13-40T99:00:00Z',
      '24/02/2026 11:35',
    ]) {
      expect(parseOpenStatesInstant(value).ok).toBe(false);
    }
  });
});

describe('hasExplicitOffset', () => {
  it('is true only when a zone designator or offset is present', () => {
    expect(hasExplicitOffset('2026-02-24T11:35:46-05:00')).toBe(true);
    expect(hasExplicitOffset('2026-02-24T11:35:46Z')).toBe(true);
    expect(hasExplicitOffset('2026-02-24T11:35:46')).toBe(false);
    expect(hasExplicitOffset('garbage')).toBe(false);
  });
});
