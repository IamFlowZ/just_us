/**
 * The sessions tracked at launch. Ingest upserts sessions from the sources later; the seed just
 * makes sure the rows bills and votes reference exist on a fresh database.
 */
import type { LegislativeSessionInsert } from '../schema/legislation.js';

/**
 * `federal:119` and `state:2026`; `is_active` is set on insert only (see `seedAll`). The dates are
 * human-verified and win over ingest: a re-seed restores them (M1-09 A16). `end_on` of a state
 * session is the actual sine die once known (2026: 2026-02-27, not Open States' 04-29 deadline).
 */
export const SEEDED_LEGISLATIVE_SESSIONS: ReadonlyArray<LegislativeSessionInsert> = [
  {
    level: 'federal',
    identifier: '119',
    name: '119th Congress',
    classification: 'regular',
    startOn: '2025-01-03',
    endOn: '2027-01-03',
  },
  {
    level: 'state',
    identifier: '2026',
    name: '2026 Regular Session',
    classification: 'regular',
    startOn: '2025-11-18',
    endOn: '2026-02-27',
    isActive: true,
  },
];
