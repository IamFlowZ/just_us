import { describe, expect, it } from 'vitest';
import type { LegislativeSessionInsert } from '../schema/legislation.js';
import { SEEDED_LEGISLATIVE_SESSIONS } from './legislative-sessions.js';
import { selectSeededSessionsToActivate } from './seeded-session-activation.js';

function stateSession(identifier: string, isActive?: boolean): LegislativeSessionInsert {
  return {
    level: 'state',
    identifier,
    name: `${identifier} Regular Session`,
    ...(isActive === undefined ? {} : { isActive }),
  };
}

describe('selectSeededSessionsToActivate', () => {
  it('activates the seeded active session on a fresh database', () => {
    expect(selectSeededSessionsToActivate(SEEDED_LEGISLATIVE_SESSIONS, [])).toEqual([
      { level: 'state', identifier: '2027' },
    ]);
  });

  it('activates 2027 on a database that holds only 2026 and 119', () => {
    expect(
      selectSeededSessionsToActivate(SEEDED_LEGISLATIVE_SESSIONS, [
        { level: 'federal', identifier: '119' },
        { level: 'state', identifier: '2026' },
      ]),
    ).toEqual([{ level: 'state', identifier: '2027' }]);
  });

  it('activates nothing once the active session exists: ingest owns the flag after insert', () => {
    expect(
      selectSeededSessionsToActivate(SEEDED_LEGISLATIVE_SESSIONS, [
        { level: 'federal', identifier: '119' },
        { level: 'state', identifier: '2026' },
        { level: 'state', identifier: '2027' },
      ]),
    ).toEqual([]);
  });

  it('matches existing keys by level as well as identifier', () => {
    expect(
      selectSeededSessionsToActivate(
        [stateSession('2027', true)],
        [{ level: 'federal', identifier: '2027' }],
      ),
    ).toEqual([{ level: 'state', identifier: '2027' }]);
  });

  it('ignores seeded rows that are inactive or leave the flag unset', () => {
    expect(
      selectSeededSessionsToActivate([stateSession('2025', false), stateSession('2026')], []),
    ).toEqual([]);
  });

  it('throws when two seeded sessions of one level are active', () => {
    expect(() =>
      selectSeededSessionsToActivate([stateSession('2026', true), stateSession('2027', true)], []),
    ).toThrow(RangeError);
  });
});
