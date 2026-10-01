import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  easternCalendarDate,
  easternOffsetMinutesAt,
  easternStartOfDay,
  easternWallTimeToInstant,
} from './eastern-time.js';

/** The variable Node reads the host time zone from; changing it at runtime takes effect. */
const TIME_ZONE_VARIABLE = 'TZ';

/** Design §3.3 reference values (Node 24.21; identical under any host TZ). */
const WALL_TIME_VECTORS = [
  {
    date: '2026-09-24',
    time: '13:45',
    instant: '2026-09-24T17:45:00.000Z',
    note: 'EDT (vote 244)',
  },
  { date: '2026-01-15', time: '15:00', instant: '2026-01-15T20:00:00.000Z', note: 'EST' },
  {
    date: '2026-03-08',
    time: '01:59',
    instant: '2026-03-08T06:59:00.000Z',
    note: 'last EST minute',
  },
  {
    date: '2026-03-08',
    time: '02:30',
    instant: '2026-03-08T07:30:00.000Z',
    note: 'gap → 03:30 EDT',
  },
  { date: '2026-03-08', time: '03:00', instant: '2026-03-08T07:00:00.000Z', note: 'EDT' },
  { date: '2026-11-01', time: '00:59', instant: '2026-11-01T04:59:00.000Z', note: 'EDT' },
  {
    date: '2026-11-01',
    time: '01:30',
    instant: '2026-11-01T05:30:00.000Z',
    note: 'ambiguous → earlier',
  },
  { date: '2026-11-01', time: '02:00', instant: '2026-11-01T07:00:00.000Z', note: 'EST' },
  {
    date: '2021-01-01',
    time: '13:38',
    instant: '2021-01-01T18:38:00.000Z',
    note: 'vote 116-2-292',
  },
] as const;

function computeAll(): readonly string[] {
  return WALL_TIME_VECTORS.map(({ date, time }) =>
    easternWallTimeToInstant(date, time).toISOString(),
  );
}

describe('easternWallTimeToInstant', () => {
  it.each(WALL_TIME_VECTORS)('$date $time → $instant ($note)', ({ date, time, instant }) => {
    expect(easternWallTimeToInstant(date, time).toISOString()).toBe(instant);
  });

  it('maps the spring-forward gap forward (07:30Z), not back to 01:30 EST (06:30Z)', () => {
    expect(easternWallTimeToInstant('2026-03-08', '02:30').toISOString()).not.toBe(
      '2026-03-08T06:30:00.000Z',
    );
  });

  it('rejects malformed or impossible input as a programmer error', () => {
    expect(() => easternWallTimeToInstant('2026-02-30', '12:00')).toThrow(RangeError);
    expect(() => easternWallTimeToInstant('2026-9-24', '12:00')).toThrow(RangeError);
    expect(() => easternWallTimeToInstant('2026-09-24', '24:00')).toThrow(RangeError);
    expect(() => easternWallTimeToInstant('2026-09-24', '12:60')).toThrow(RangeError);
    expect(() => easternWallTimeToInstant('2026-09-24', '1:45')).toThrow(RangeError);
  });

  describe('host time zone independence', () => {
    const originalTimeZone = process.env[TIME_ZONE_VARIABLE];
    let hostValues: readonly string[] = [];

    beforeAll(() => {
      hostValues = computeAll();
      process.env[TIME_ZONE_VARIABLE] = 'Asia/Kolkata';
    });

    afterAll(() => {
      if (originalTimeZone === undefined) {
        delete process.env[TIME_ZONE_VARIABLE];
      } else {
        process.env[TIME_ZONE_VARIABLE] = originalTimeZone;
      }
    });

    it('gives identical instants under TZ=Asia/Kolkata', () => {
      expect(new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset()).toBe(-330);
      expect(computeAll()).toEqual(hostValues);
      expect(computeAll()).toEqual(WALL_TIME_VECTORS.map((vector) => vector.instant));
    });
  });
});

describe('easternOffsetMinutesAt', () => {
  it('is −240 in summer and −300 in winter', () => {
    expect(easternOffsetMinutesAt(Date.parse('2026-07-01T12:00:00Z'))).toBe(-240);
    expect(easternOffsetMinutesAt(Date.parse('2026-01-01T12:00:00Z'))).toBe(-300);
  });

  it('switches exactly at 07:00Z on the second Sunday of March 2026', () => {
    expect(easternOffsetMinutesAt(Date.parse('2026-03-08T06:59:59Z'))).toBe(-300);
    expect(easternOffsetMinutesAt(Date.parse('2026-03-08T07:00:00Z'))).toBe(-240);
  });

  it('rejects a non-finite instant', () => {
    expect(() => easternOffsetMinutesAt(Number.NaN)).toThrow(RangeError);
  });
});

describe('easternCalendarDate', () => {
  it('uses the New York date around midnight UTC', () => {
    expect(easternCalendarDate(new Date('2026-09-25T03:30:00Z'))).toBe('2026-09-24');
    expect(easternCalendarDate(new Date('2026-09-25T04:00:00Z'))).toBe('2026-09-25');
    expect(easternCalendarDate(new Date('2027-01-03T04:59:00Z'))).toBe('2027-01-02');
  });

  it('rejects an invalid Date', () => {
    expect(() => easternCalendarDate(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('easternStartOfDay', () => {
  it('is Eastern midnight', () => {
    expect(easternStartOfDay('2026-09-24').toISOString()).toBe('2026-09-24T04:00:00.000Z');
    expect(easternStartOfDay('2026-01-14').toISOString()).toBe('2026-01-14T05:00:00.000Z');
  });
});
