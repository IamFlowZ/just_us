/**
 * Acceptance test for the soft-delete round trip on `vote_positions` (the implementer's attack list:
 * "positions (a vote's members list shrinks)"), independent of the implementer's own tests, using the
 * real recorded 119-2-123 roll call and the public `mapHouseVote` + `loadVote` interface directly.
 */
import { votePositions } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { houseVoteMembersUrl } from '../congress-gov/congress-gov-urls.js';
import { houseVoteMemberVotesSchema } from '../congress-gov/schemas/house-votes.js';
import { mapHouseVote } from '../mappers/house-vote-mapper.js';
import { seedReferenceData } from '../testing/federal-database.js';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { createDatabaseFederalWriter } from './federal-writer.js';
import { loadVote } from './vote-loader.js';

const database = useIsolatedTestDatabase();
const ROLL_123_URL = houseVoteMembersUrl(119, 2, 123);
const REQUESTED = { congress: 119, session: 2 as const, rollCallNumber: 123 };

describe('loadVote: soft-delete round trip for positions when a vote’s members list shrinks', () => {
  it('marks a departed Indiana voter’s position removed, then restores the same row when they reappear', async () => {
    await seedReferenceData(database.db);
    const writer = createDatabaseFederalWriter(database.db);
    const sessionId = await writer.ensureCongressSession(119);
    const context = { sessionId, legislatorIds: new Map<string, string>(), stateCode: 'IN' };

    const fixture = await readJsonFixture(ROLL_123_URL, houseVoteMemberVotesSchema);
    const fullPayload = fixture.value.houseRollCallVoteMemberVotes;
    const fullMapped = mapHouseVote(
      { value: fullPayload, meta: fixture.meta },
      { ...context, requested: REQUESTED },
    );
    if (fullMapped.positions.length === 0) {
      throw new Error('fixture invariant: roll 119-2-123 has no Indiana positions to test against');
    }
    const [departing] = fullMapped.positions;
    if (departing === undefined) {
      throw new Error('unreachable: length checked above');
    }

    const first = await loadVote(database.db, fullMapped);
    expect(first.outcome).not.toBe('unchanged');
    const [original] = await database.db
      .select({ id: votePositions.id, removedAt: votePositions.removedAt })
      .from(votePositions)
      .where(eq(votePositions.voterKey, departing.voterKey));
    expect(original?.removedAt).toBeNull();

    // The members list shrinks: this Indiana voter's result is no longer present at all.
    const shrunkPayload = {
      ...fullPayload,
      results: fullPayload.results.filter((result) => result.bioguideID !== departing.voterKey),
    };
    const shrunkMapped = mapHouseVote(
      { value: shrunkPayload, meta: fixture.meta },
      { ...context, requested: REQUESTED },
    );
    const second = await loadVote(database.db, shrunkMapped);
    expect(second.removed).toBeGreaterThanOrEqual(1);
    const [afterShrink] = await database.db
      .select({ id: votePositions.id, removedAt: votePositions.removedAt })
      .from(votePositions)
      .where(eq(votePositions.voterKey, departing.voterKey));
    expect(afterShrink).toMatchObject({ id: original?.id, removedAt: expect.any(Date) });

    // They reappear: the same row is restored in place, not re-created.
    const third = await loadVote(database.db, fullMapped);
    expect(third.restored).toBeGreaterThanOrEqual(1);
    const [restored] = await database.db
      .select({ id: votePositions.id, removedAt: votePositions.removedAt })
      .from(votePositions)
      .where(eq(votePositions.voterKey, departing.voterKey));
    expect(restored).toEqual({ id: original?.id, removedAt: null });
  });
});
