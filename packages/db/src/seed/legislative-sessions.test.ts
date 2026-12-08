import { describe, expect, it } from 'vitest';
import { SEEDED_LEGISLATIVE_SESSIONS } from './legislative-sessions.js';

const stateSessions = SEEDED_LEGISLATIVE_SESSIONS.filter((session) => session.level === 'state');

function requireDate(value: string | null | undefined, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} has no date`);
  }
  return value;
}

describe('SEEDED_LEGISLATIVE_SESSIONS', () => {
  it('seeds the 2026 and 2027 Indiana regular sessions', () => {
    expect(stateSessions.map((session) => session.identifier)).toEqual(['2026', '2027']);
    expect(stateSessions.every((session) => session.classification === 'regular')).toBe(true);
  });

  it('marks exactly one state session active, the 2027 session', () => {
    expect(
      stateSessions.filter((session) => session.isActive === true).map((s) => s.identifier),
    ).toEqual(['2027']);
  });

  it('marks at most one session active per level', () => {
    const activeLevels = SEEDED_LEGISLATIVE_SESSIONS.filter(
      (session) => session.isActive === true,
    ).map((session) => session.level);
    expect(new Set(activeLevels).size).toBe(activeLevels.length);
  });

  it('starts 2027 on Organization Day and ends it at the budget-session deadline', () => {
    expect(stateSessions.find((session) => session.identifier === '2027')).toMatchObject({
      name: '2027 Regular Session',
      startOn: '2026-11-17',
      endOn: '2027-04-29',
    });
  });

  it('gives every state session ordered dates, and the sessions do not overlap', () => {
    const ranges = stateSessions.map((session) => ({
      startOn: requireDate(session.startOn, `${session.identifier} start`),
      endOn: requireDate(session.endOn, `${session.identifier} end`),
    }));
    for (const range of ranges) {
      expect(range.startOn < range.endOn).toBe(true);
    }
    const byStart = [...ranges].sort((left, right) => (left.startOn < right.startOn ? -1 : 1));
    for (const [index, range] of byStart.entries()) {
      const next = byStart[index + 1];
      if (next !== undefined) {
        expect(range.endOn < next.startOn).toBe(true);
      }
    }
  });

  it('keeps every seeded date an ISO calendar date', () => {
    for (const session of SEEDED_LEGISLATIVE_SESSIONS) {
      for (const value of [session.startOn, session.endOn]) {
        expect(value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10)).toBe(value);
      }
    }
  });
});
