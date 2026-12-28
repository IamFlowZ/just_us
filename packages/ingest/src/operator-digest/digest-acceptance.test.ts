/** Tester's acceptance cases for M2-26: weeks, our own checks, and what journal lines can leak. */
import { describe, expect, it } from 'vitest';
import { isoWeekOf, lastDayOf, parseDigestWindow } from './digest-window.js';
import { summarizeAlerts } from './sections/host-captures.js';
import { summarizeLookups } from './sections/lookups.js';
import { FIXTURE_WINDOW } from './testing/digest-fixtures.js';

const seconds = (instant: string): number => Date.parse(instant) / 1_000;
const DAY = 86_400;
const windowStarting = (day: string, collectedAfter = 7 * DAY + 12 * 3_600) => {
  const start = seconds(`${day}T00:00:00Z`);
  return parseDigestWindow(
    JSON.stringify({
      startAt: start,
      endAt: start + 7 * DAY,
      alertsSinceAt: start,
      collectedAt: start + collectedAfter,
    }),
  );
};

describe('the week', () => {
  it.each([
    ['2026-03-02', '2026-W10', '2026-03-08'], // ends on the US spring-forward Sunday
    ['2026-10-26', '2026-W44', '2026-11-01'], // ends on the fall-back Sunday
    ['2026-12-21', '2026-W52', '2026-12-27'],
    ['2026-12-28', '2026-W53', '2027-01-03'],
    ['2027-01-04', '2027-W01', '2027-01-10'],
    ['2024-12-30', '2025-W01', '2025-01-05'],
    ['2028-01-03', '2028-W01', '2028-01-09'],
  ])('starting %s is %s', (monday, week, sunday) => {
    const window = windowStarting(monday);
    expect(isoWeekOf(window)).toBe(week);
    expect(lastDayOf(window)).toBe(sunday);
  });

  it.each([
    ['a Sunday start', '2026-12-20'],
    ['a Tuesday start', '2026-12-22'],
  ])('refuses %s', (_name, day) => {
    expect(() => windowStarting(day)).toThrow('Monday');
  });
});

const AT = new Date('2026-12-23T12:00:00.000Z');
const line = (outcome: string, extra: Record<string, unknown> = {}) => ({
  at: AT,
  record: { msg: 'address lookup request finished', outcome, ...extra },
});
const marker = (statuses: string, at: Date = AT) => ({
  at,
  record: { msg: 'synthetic lookups finished', statuses },
});
const repeat = <T>(count: number, value: T): readonly T[] =>
  Array.from({ length: count }, () => value);

describe('our own checks', () => {
  const visitors = [...repeat(5, line('no-match')), ...repeat(3, line('rate-limited'))];

  it.each([
    ['not at all', [], 5, 3, 0],
    ['once', [marker('200')], 4, 3, 1],
    ['twice', [marker('200'), marker('200')], 3, 3, 2],
    ['with a probe run', [marker('200 200 429 429')], 3, 1, 4],
    ['with statuses that say nothing', [marker('503 500 303')], 5, 3, 0],
    ['in another week', [marker('200', new Date('2026-12-28T00:00:00Z'))], 5, 3, 0],
  ] as const)('smoke ran %s', (_name, markers, noMatch, turnedAway, synthetic) => {
    const section = summarizeLookups(visitors, markers, FIXTURE_WINDOW);
    expect(section.byGroup).toMatchObject({ noMatch, turnedAway });
    expect(section.synthetic).toBe(synthetic);
  });

  it('never goes below zero', () => {
    const section = summarizeLookups([], [marker('200 429')], FIXTURE_WINDOW);
    expect(section).toMatchObject({ attempted: 0, synthetic: 0, outcomes: [] });
  });

  it('ignores a forged or malformed marker', () => {
    const section = summarizeLookups(
      [line('no-match')],
      [marker('200, 200'), marker(''), marker('two hundred')],
      FIXTURE_WINDOW,
    );
    expect(section.byGroup.noMatch).toBe(1);
  });
});

describe('journal lines', () => {
  const typed = '1 Nonexistent Fixture Way';

  it('reads nothing of a lookup line but its outcome', () => {
    const section = summarizeLookups(
      [
        line('failed', { err: { message: typed }, query: `address=${typed}` }),
        line(`${typed}?q=203.0.113.7`),
        line('__proto__'),
        line('constructor'),
        line('toString'),
      ],
      [],
      FIXTURE_WINDOW,
    );
    expect(section).toMatchObject({ attempted: 1, unrecognised: 4 });
    expect(JSON.stringify(section)).not.toContain('Nonexistent');
  });

  it('redacts a query string that reaches an alert summary, and drops foreign subjects', () => {
    const alert = (subject: string, summary: string) => ({
      at: AT,
      record: {
        msg: 'operational event',
        operationalEvent: { subject, summary, context: { address: typed } },
      },
    });
    const section = summarizeAlerts(
      [
        alert(
          'just-us-dump.service',
          'Location: /lookup/results?address=1%20Nonexistent%20Fixture%20Way&ip=203.0.113.7',
        ),
        alert(typed, 'x'),
      ],
      `● ${typed} loaded failed\n`,
      FIXTURE_WINDOW,
    );
    const text = JSON.stringify(section);
    expect(text).not.toContain('Nonexistent');
    expect(text).not.toContain('203.0.113');
    expect(section.alerts.map(({ subject }) => subject).toSorted()).toEqual([
      '[removed]',
      'just-us-dump.service',
    ]);
  });
});
