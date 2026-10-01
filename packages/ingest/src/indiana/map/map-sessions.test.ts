import { describe, expect, it } from 'vitest';
import type { OpenStatesJurisdictionDto, OpenStatesLegislativeSessionDto } from '../client/dtos.js';
import { recordedJurisdiction } from '../test-support/recorded-fixtures.js';
import { deriveActiveSessionIdentifier, mapJurisdictionSessions } from './map-sessions.js';

function withSessions(
  jurisdiction: OpenStatesJurisdictionDto,
  sessions: readonly OpenStatesLegislativeSessionDto[],
): OpenStatesJurisdictionDto {
  return { ...jurisdiction, legislative_sessions: [...sessions] };
}

function recordedSession(identifier: string): OpenStatesLegislativeSessionDto {
  const session = recordedJurisdiction().legislative_sessions.find(
    (candidate) => candidate.identifier === identifier,
  );
  if (session === undefined) {
    throw new Error(`No recorded session ${identifier}`);
  }
  return session;
}

describe('mapJurisdictionSessions (recorded jurisdiction)', () => {
  const mapping = mapJurisdictionSessions(recordedJurisdiction());

  it('maps all 20 Indiana sessions, 2009 to 2026', () => {
    expect(mapping.rows).toHaveLength(20);
    expect(mapping.rows.map((row) => row.identifier)).toContain('2018ss1');
    expect(mapping.issues).toEqual([]);
  });

  it('derives 2026 as the one active session (latest start_date; the API has no flag)', () => {
    expect(mapping.activeIdentifier).toBe('2026');
    expect(mapping.rows.filter((row) => row.isActive).map((row) => row.identifier)).toEqual([
      '2026',
    ]);
  });

  it("keeps Open States' own dates and the whole session, bulk downloads included, as raw", () => {
    const row2026 = mapping.rows.find((row) => row.identifier === '2026');
    expect(row2026).toMatchObject({
      level: 'state',
      identifier: '2026',
      name: '2026 Regular Session',
      classification: 'regular',
      startOn: '2026-01-09',
      endOn: '2026-04-29',
      isActive: true,
    });
    expect(row2026?.raw).toEqual(recordedSession('2026'));
    expect(JSON.stringify(row2026?.raw)).toContain(
      'https://data.openstates.org/csv/latest/IN_2026_csv_6NbxAowVmkzOZ0o9AzbUby.zip',
    );
  });

  it("maps 'primary' and '' to 'regular'", () => {
    const byIdentifier = new Map(mapping.rows.map((row) => [row.identifier, row]));
    expect(recordedSession('2025').classification).toBe('primary');
    expect(byIdentifier.get('2025')?.classification).toBe('regular');
    expect(recordedSession('2009').classification).toBe('');
    expect(byIdentifier.get('2009')?.classification).toBe('regular');
  });
});

describe('mapJurisdictionSessions (synthetic variants of the recorded sessions)', () => {
  const jurisdiction = recordedJurisdiction();
  const session2026 = recordedSession('2026');

  it('breaks a start-date tie by the greatest identifier', () => {
    const special = { ...session2026, identifier: '2026ss1', name: '2026 Special Session' };
    const mapping = mapJurisdictionSessions(withSessions(jurisdiction, [session2026, special]));
    expect(mapping.activeIdentifier).toBe('2026ss1');
    expect(mapping.rows.filter((row) => row.isActive)).toHaveLength(1);
  });

  it("maps 'special' to 'special' and passes an unknown classification through with an issue", () => {
    const mapping = mapJurisdictionSessions(
      withSessions(jurisdiction, [
        { ...session2026, identifier: '2026ss1', classification: 'special' },
        { ...session2026, identifier: '2027', classification: 'interim' },
      ]),
    );
    expect(mapping.rows.map((row) => row.classification)).toEqual(['special', 'interim']);
    expect(mapping.issues).toEqual([
      { kind: 'unrecognized-session-classification', detail: '2027: interim' },
    ]);
  });

  it('turns empty or malformed dates into null, and sorts a session without a start first', () => {
    const undated = { ...session2026, identifier: '2027', start_date: '', end_date: 'TBD' };
    const mapping = mapJurisdictionSessions(withSessions(jurisdiction, [undated, session2026]));
    expect(mapping.rows[0]).toMatchObject({ identifier: '2027', startOn: null, endOn: null });
    expect(mapping.activeIdentifier).toBe('2026');
  });

  it('throws when there are no sessions (a programmer error: the DTO requires one)', () => {
    expect(() => deriveActiveSessionIdentifier([])).toThrow(RangeError);
  });
});
