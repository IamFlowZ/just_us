/**
 * Acceptance tests for AC1 ("Sessions upserted from the jurisdiction endpoint with `is_active` and
 * bulk download URLs kept in `raw`") derived from the card and docs/design/M1-06-open-states.md
 * §3.6/§4.1 (F1: `is_active` is derived — the session with the latest `start_date`, ties broken by
 * the greatest identifier), independent of the implementer's own map-sessions.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { OpenStatesJurisdictionDto, OpenStatesLegislativeSessionDto } from '../client/dtos.js';
import { INDIANA_JURISDICTION_ID } from '../constants.js';
import { recordedJurisdiction } from '../test-support/recorded-fixtures.js';
import { deriveActiveSessionIdentifier, mapJurisdictionSessions } from './map-sessions.js';

function session(
  overrides: Partial<OpenStatesLegislativeSessionDto> & { readonly identifier: string },
): OpenStatesLegislativeSessionDto {
  return {
    name: `${overrides.identifier} Regular Session`,
    classification: 'primary',
    start_date: '',
    end_date: '',
    ...overrides,
  };
}

function jurisdiction(
  sessions: readonly OpenStatesLegislativeSessionDto[],
): OpenStatesJurisdictionDto {
  return {
    id: INDIANA_JURISDICTION_ID,
    name: 'Indiana',
    latest_bill_update: '2026-09-26T00:00:00Z',
    latest_people_update: '2026-09-26T00:00:00Z',
    legislative_sessions: [...sessions],
  };
}

describe('mapJurisdictionSessions (AC1)', () => {
  it('derives is_active as the session with the latest start_date on the real recorded jurisdiction', () => {
    const mapping = mapJurisdictionSessions(recordedJurisdiction());

    const active = mapping.rows.filter((row) => row.isActive);
    expect(active).toHaveLength(1);
    expect(mapping.activeIdentifier).toBe('2026');
    expect(active[0]?.identifier).toBe('2026');
  });

  it('keeps the whole session payload, including downloads[], in raw for the active session', () => {
    const mapping = mapJurisdictionSessions(recordedJurisdiction());
    const active = mapping.rows.find((row) => row.identifier === mapping.activeIdentifier);

    expect(active).toBeDefined();
    const raw = active?.raw as OpenStatesLegislativeSessionDto;
    expect(raw.identifier).toBe('2026');
    expect(Array.isArray(raw.downloads)).toBe(true);
    expect(raw.downloads?.length ?? 0).toBeGreaterThan(0);
    for (const download of raw.downloads ?? []) {
      expect(typeof download.url).toBe('string');
      expect(typeof download.data_type).toBe('string');
    }
  });

  it('maps every real session row: level state, name and dates carried through', () => {
    const mapping = mapJurisdictionSessions(recordedJurisdiction());
    expect(mapping.rows.length).toBeGreaterThanOrEqual(15);
    for (const row of mapping.rows) {
      expect(row.level).toBe('state');
      expect(row.name.length).toBeGreaterThan(0);
    }
  });

  it('breaks a start_date tie by the greatest identifier (F1)', () => {
    const identifier = deriveActiveSessionIdentifier([
      session({ identifier: '2026', start_date: '2026-01-09' }),
      session({ identifier: '2027', start_date: '2026-01-09' }),
      session({ identifier: '2025', start_date: '2025-01-09' }),
    ]);
    expect(identifier).toBe('2027');
  });

  it('sorts a session with no start_date before every dated session, never as active', () => {
    const identifier = deriveActiveSessionIdentifier([
      session({ identifier: '2028', start_date: '' }),
      session({ identifier: '2026', start_date: '2026-01-09' }),
    ]);
    expect(identifier).toBe('2026');
  });

  it('maps classification primary -> regular and special -> special, flagging anything else', () => {
    const mapping = mapJurisdictionSessions(
      jurisdiction([
        session({ identifier: '2026', classification: 'primary', start_date: '2026-01-09' }),
        session({ identifier: '2022ss1', classification: 'special', start_date: '2022-07-25' }),
        session({ identifier: 'legacy', classification: '', start_date: '2001-01-01' }),
        session({
          identifier: 'weird',
          classification: 'unicameral-emergency',
          start_date: '2000-01-01',
        }),
      ]),
    );
    const byIdentifier = new Map(mapping.rows.map((row) => [row.identifier, row]));
    expect(byIdentifier.get('2026')?.classification).toBe('regular');
    expect(byIdentifier.get('2022ss1')?.classification).toBe('special');
    expect(byIdentifier.get('legacy')?.classification).toBe('regular');
    expect(byIdentifier.get('weird')?.classification).toBe('unicameral-emergency');
    expect(mapping.issues).toContainEqual({
      kind: 'unrecognized-session-classification',
      detail: 'weird: unicameral-emergency',
    });
  });

  it('maps an empty start_date / end_date to null rather than the empty string', () => {
    const mapping = mapJurisdictionSessions(
      jurisdiction([session({ identifier: '2026', start_date: '', end_date: '' })]),
    );
    expect(mapping.rows[0]?.startOn).toBeNull();
    expect(mapping.rows[0]?.endOn).toBeNull();
  });

  it('trusts the upstream classification field as given, even for a real special session (2018ss1, 2022ss1)', () => {
    // Correction: on the real recorded jurisdiction, Open States does NOT reliably mark its own
    // special sessions with classification 'special' -- 2018ss1 carries '' and 2022ss1 carries
    // 'primary' (verified directly against the recorded fixture JSON). The mapper is therefore
    // right not to special-case the 'ss1' identifier suffix: it maps exactly what upstream sends
    // ('' -> 'regular', 'primary' -> 'regular'), which is what this test now documents. A prior
    // version of this test wrongly assumed 'ss1' implied classification 'special' upstream; that
    // assumption did not hold against the real data and has been corrected here, not weakened.
    const real = recordedJurisdiction();
    const specials = real.legislative_sessions.filter((entry) => entry.identifier.endsWith('ss1'));
    expect(specials.length).toBeGreaterThan(0);
    const mapping = mapJurisdictionSessions(real);
    for (const special of specials) {
      const row = mapping.rows.find((candidate) => candidate.identifier === special.identifier);
      expect(row).toBeDefined();
      expect(row?.classification).toBe(
        special.classification === 'special' ? 'special' : 'regular',
      );
    }
  });
});
