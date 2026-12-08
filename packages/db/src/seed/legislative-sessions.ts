/**
 * The sessions tracked at launch. Ingest upserts sessions from the sources later; the seed just
 * makes sure the rows bills and votes reference exist on a fresh database.
 *
 * Dates are researched and git-tracked, and a re-seed restores them: correct a date here and
 * re-seed (design M1-09 §4.10). Indiana ingest only fills dates that are null.
 */
import type { LegislativeSessionInsert } from '../schema/legislation.js';

/**
 * `federal:119`, `state:2026` and `state:2027`. At most one row per level is `isActive`.
 *
 * `is_active` is written on insert only, plus one cutover rule (see `seedAll`): when this run
 * inserts an active row, every other session of its level is demoted. So a database that holds
 * 2026 active ends with 2027 active and 2026 inactive after its next seed.
 *
 * The dates are human-verified and win over ingest: a re-seed restores them (M1-09 A16). `end_on`
 * of a state session is the actual sine die once known (2026: 2026-02-27, not Open States' 04-29
 * deadline).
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
    isActive: false,
  },
  {
    level: 'state',
    // Open States' identifier pattern ('2025', '2026'); not listed upstream as of 2026-11-15.
    identifier: '2027',
    name: '2027 Regular Session',
    classification: 'regular',
    // Organization Day, as the 2026 row starts on 2025's.
    startOn: '2026-11-17',
    // The adjournment deadline for an odd-year (budget) session, not sine die: replace it with the
    // real sine die date once the session adjourns, then re-seed (as was done for 2026).
    endOn: '2027-04-29',
    isActive: true,
  },
];
