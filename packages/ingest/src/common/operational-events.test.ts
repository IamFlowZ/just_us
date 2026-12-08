import { createOperationalEvent } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { senateInvariantError } from '../federal/senate/senate-xml-invariants.js';
import { SourceDataError } from './errors.js';
import {
  ALERTING_SOURCE_INVARIANT_SEVERITIES,
  INGEST_OPERATIONAL_EVENT_KINDS,
  sourceInvariantEvent,
} from './operational-events.js';

const SCOPE = 'senate:votes:119-2';

describe('sourceInvariantEvent', () => {
  it('maps a menu-unavailable SourceDataError to a critical event', () => {
    const error = senateInvariantError({
      entity: 'senate-vote-menu',
      key: 'menu 119-2',
      invariant: 'menu-unavailable',
      detail: 'the menu is not found (HTTP 302), yet the scope has 412 stored live votes',
      context: { reason: 'redirect', location: '/file_not_found.htm', storedLiveVotes: 412 },
    });
    const event = sourceInvariantEvent(error, SCOPE);
    expect(event).toEqual({
      kind: 'menu-unavailable',
      severity: 'critical',
      source: 'senate.gov',
      subject: 'menu 119-2',
      summary: error.message,
      context: expect.objectContaining({
        scope: SCOPE,
        invariant: 'menu-unavailable',
        reason: 'redirect',
        storedLiveVotes: 412,
      }),
    });
    // A valid operational event as is.
    expect(() => createOperationalEvent(event ?? fail(), 0)).not.toThrow();
  });

  it('maps a thrown menu-lost-votes to a warning', () => {
    const error = senateInvariantError({
      entity: 'senate-vote-menu',
      key: 'menu 119-2',
      invariant: 'menu-lost-votes',
      detail: 'the menu lists no vote',
    });
    expect(sourceInvariantEvent(error, SCOPE)).toMatchObject({
      kind: 'menu-lost-votes',
      severity: 'warning',
    });
  });

  it('is null for other invariants, invariant-less SourceDataErrors and other errors', () => {
    const tally = senateInvariantError({
      entity: 'senate-vote',
      key: '119-2-00244',
      invariant: 'tally-mismatch',
      detail: 'yes 48 ≠ yeas 49',
    });
    expect(sourceInvariantEvent(tally, SCOPE)).toBeNull();
    const noInvariant = new SourceDataError({
      source: 'congress.gov',
      entity: 'bill',
      key: '119-hr-1',
      problem: 'text URL names another bill',
    });
    expect(sourceInvariantEvent(noInvariant, SCOPE)).toBeNull();
    expect(sourceInvariantEvent(new Error('menu-unavailable'), SCOPE)).toBeNull();
    expect(sourceInvariantEvent('menu-unavailable', SCOPE)).toBeNull();
  });

  it('gives every kind a severity', () => {
    expect(Object.keys(ALERTING_SOURCE_INVARIANT_SEVERITIES).toSorted()).toEqual(
      Object.values(INGEST_OPERATIONAL_EVENT_KINDS).toSorted(),
    );
  });
});

function fail(): never {
  throw new Error('expected an event');
}
