import { describe, expect, it } from 'vitest';
import { CROSSWALK_SCOPE } from '../crosswalk/legislator-crosswalk.js';
import { billsScope, houseVotesScope, membersScope } from '../federal/federal-options.js';
import { senateVotesScope } from '../federal/senate/senate-votes-session.js';
import { INDIANA_INGEST_SCOPES, indianaBillsScope } from '../indiana/constants.js';
import { parseIngestScope } from './parse-ingest-scope.js';

describe('parseIngestScope', () => {
  it('reads every scope the builders produce', () => {
    expect(parseIngestScope(membersScope(119))).toEqual({ kind: 'federal-members', congress: 119 });
    expect(parseIngestScope(billsScope(119))).toEqual({ kind: 'federal-bills', congress: 119 });
    expect(parseIngestScope(houseVotesScope(119, 2))).toEqual({
      kind: 'house-votes',
      congress: 119,
      session: 2,
    });
    expect(parseIngestScope(senateVotesScope(119, 1))).toEqual({
      kind: 'senate-votes',
      congress: 119,
      session: 1,
    });
    expect(parseIngestScope(CROSSWALK_SCOPE)).toEqual({ kind: 'federal-identifiers' });
    expect(parseIngestScope(INDIANA_INGEST_SCOPES.sessions)).toEqual({ kind: 'indiana-sessions' });
    expect(parseIngestScope(INDIANA_INGEST_SCOPES.people)).toEqual({ kind: 'indiana-people' });
    expect(parseIngestScope(INDIANA_INGEST_SCOPES.termHistory)).toEqual({
      kind: 'indiana-term-history',
    });
    expect(parseIngestScope(indianaBillsScope('2026'))).toEqual({
      kind: 'indiana-bills',
      session: '2026',
    });
    expect(parseIngestScope(indianaBillsScope('2025ss1'))).toEqual({
      kind: 'indiana-bills',
      session: '2025ss1',
    });
  });

  it.each([
    'senate:votes',
    'federal:votes:119-3',
    'federal:members:0',
    'federal:members:119x',
    'indiana:bills:',
    'something:else',
    '',
  ])('reads %j as unknown', (scope) => {
    expect(parseIngestScope(scope)).toEqual({ kind: 'unknown', scope });
  });
});
