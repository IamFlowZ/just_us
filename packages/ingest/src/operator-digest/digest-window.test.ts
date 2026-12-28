import { describe, expect, it } from 'vitest';
import { DigestWindowError } from '../common/errors.js';
import { isInWindow, isoWeekOf, lastDayOf, parseDigestWindow } from './digest-window.js';

const seconds = (instant: string): number => Date.parse(instant) / 1_000;
const windowText = (monday: string, overrides: Readonly<Record<string, unknown>> = {}): string => {
  const startAt = seconds(`${monday}T00:00:00Z`);
  const endAt = startAt + 7 * 86_400;
  return JSON.stringify({
    startAt,
    endAt,
    alertsSinceAt: startAt,
    collectedAt: endAt + 43_200,
    ...overrides,
  });
};

describe('parseDigestWindow', () => {
  it('reads epoch seconds', () => {
    const window = parseDigestWindow(windowText('2026-12-21'));
    expect(window).toEqual({
      startAt: '2026-12-21T00:00:00.000Z',
      endAt: '2026-12-28T00:00:00.000Z',
      alertsSinceAt: '2026-12-21T00:00:00.000Z',
      collectedAt: '2026-12-28T12:00:00.000Z',
    });
    expect(lastDayOf(window)).toBe('2026-12-27');
    expect(isInWindow(new Date('2026-12-21T00:00:00.000Z'), window)).toBe(true);
    expect(isInWindow(new Date('2026-12-27T23:59:59.999Z'), window)).toBe(true);
    expect(isInWindow(new Date('2026-12-28T00:00:00.000Z'), window)).toBe(false);
  });

  it('reads that the alert cursor was reset', () => {
    const window = parseDigestWindow(windowText('2026-12-21', { alertCursorWasReset: true }));
    expect(window.alertCursorWasReset).toBe(true);
  });

  it.each([
    ['absent', null],
    ['not JSON', '{'],
    ['a Tuesday', windowText('2026-12-22')],
    ['six days', windowText('2026-12-21', { endAt: seconds('2026-12-27T00:00:00Z') })],
    ['text instead of a number', windowText('2026-12-21', { startAt: '1797811200' })],
    [
      'collected before it ended',
      windowText('2026-12-21', { collectedAt: seconds('2026-12-24T00:00:00Z') }),
    ],
  ])('throws when it is %s', (_name, text) => {
    expect(() => parseDigestWindow(text)).toThrow(DigestWindowError);
  });
});

it.each([
  ['2026-12-21', '2026-W52'],
  ['2026-12-28', '2026-W53'],
  ['2027-01-04', '2027-W01'],
  ['2024-12-30', '2025-W01'],
  ['2027-12-27', '2027-W52'],
])('the week of %s is %s', (monday, week) => {
  expect(isoWeekOf(parseDigestWindow(windowText(monday)))).toBe(week);
});
