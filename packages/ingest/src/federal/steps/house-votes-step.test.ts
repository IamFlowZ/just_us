import { describe, expect, it } from 'vitest';
import type { HouseVoteListItem } from '../congress-gov/schemas/house-votes.js';
import {
  CLERK_MAX_PROBES_PER_RUN,
  HOUSE_VOTE_LAG_ALLOWANCE_MS,
  orderNewestFirst,
  shouldStopHouseVoteScan,
} from './house-votes-step.js';

describe('shouldStopHouseVoteScan', () => {
  const since = new Date('2026-09-10T00:00:00Z');
  const boundary = new Date(since.getTime() - HOUSE_VOTE_LAG_ALLOWANCE_MS);

  it('pins the constants', () => {
    expect(HOUSE_VOTE_LAG_ALLOWANCE_MS).toBe(172_800_000);
    expect(CLERK_MAX_PROBES_PER_RUN).toBe(1_000);
  });

  it('stops at a known, unchanged vote older than since minus the allowance', () => {
    expect(
      shouldStopHouseVoteScan({
        knownUnchanged: true,
        startDate: new Date(boundary.getTime() - 1),
        since,
      }),
    ).toBe(true);
  });

  it('keeps walking inside the allowance, for unknown or changed votes, and on a first run', () => {
    expect(shouldStopHouseVoteScan({ knownUnchanged: true, startDate: boundary, since })).toBe(
      false,
    );
    expect(
      shouldStopHouseVoteScan({
        knownUnchanged: false,
        startDate: new Date('2020-01-01T00:00:00Z'),
        since,
      }),
    ).toBe(false);
    expect(
      shouldStopHouseVoteScan({
        knownUnchanged: true,
        startDate: new Date('2020-01-01T00:00:00Z'),
        since: undefined,
      }),
    ).toBe(false);
  });
});

describe('orderNewestFirst', () => {
  const item = (rollCallNumber: number): HouseVoteListItem => ({
    congress: 119,
    sessionNumber: 2,
    rollCallNumber,
    startDate: '2026-01-01T12:00:00-05:00',
    updateDate: '2026-01-02T12:00:00-05:00',
  });
  it('sorts by roll number descending and walks a repeated roll once', () => {
    expect(
      orderNewestFirst([item(74), item(306), item(1), item(74)]).map(
        (entry) => entry.rollCallNumber,
      ),
    ).toEqual([306, 74, 1]);
  });
});
