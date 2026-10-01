import { votes } from '@just-us/db';
import { withDeletesForbidden } from '@just-us/db/testing';
import { eq, isNotNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { voteMenuUrl } from './senate-gov-urls.js';
import { ensureCongressSession } from './support/congress-session.js';
import { contentSha256 } from './support/content-hash.js';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import { fixtureRollCall } from './testing/fixture-votes.js';
import {
  DAY_MS,
  detailUrl,
  HOUR_MS,
  MENU_119_2,
  MENU_LAST_MODIFIED,
  menuBefore244,
  menuServedAt,
  useStepHarness,
} from './testing/step-harness.js';
import { serveRecorded } from './testing/test-http.js';

/** The vote the trimmed menu no longer lists. */
const VANISHED_SOURCE_ID = '119-2-00244';

/** The recorded 119-2 menu without vote 244, published after the recorded one. */
function menuWithout244(): ReadonlyMap<string, () => Promise<Response>> {
  return new Map([[MENU_119_2, menuBefore244(new Date('2026-09-26T00:00:00Z'))]]);
}

describe('runSenateVotesStep: full passes', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('(d) the weekly full pass re-fetches everything and rewrites only a vote whose hash differs', async () => {
    await step.run();
    await step.database.db
      .update(votes)
      .set({ contentSha256: 'stale-hash' })
      .where(eq(votes.sourceId, '119-2-00241'));
    const before = await step.storedVotes();
    step.clock().advanceBy(7 * DAY_MS);
    const weekly = await step.run();

    expect(weekly.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(weekly.detailRequests).toHaveLength(8);
    expect(weekly.outcome.votes.since).toBeUndefined();
    expect(weekly.outcome.votes.counts).toMatchObject({
      fetched: 8,
      updated: 1,
      unchanged: 7,
      inserted: 0,
    });
    const after = await step.storedVotes();
    const vote241 = after.find((vote) => vote.sourceId === '119-2-00241');
    expect(vote241?.id).toBe(before.find((vote) => vote.sourceId === '119-2-00241')?.id);
    expect(vote241?.contentSha256).toBe(contentSha256(fixtureRollCall(119, 2, 241)));
    expect(after.filter((vote) => vote.sourceId !== '119-2-00241')).toEqual(
      before.filter((vote) => vote.sourceId !== '119-2-00241'),
    );
    expect((await step.sessionRuns()).map((row) => row.since)).toEqual([null, null]);
  });

  it('(d′) no automatic full pass before seven days; `refresh` forces one', async () => {
    await step.run();
    step.clock().advanceBy(7 * DAY_MS - 1);
    const almostWeekly = await step.run();
    expect(almostWeekly.menuRequests[0]?.ifModifiedSince).not.toBeNull();
    step.clock().advanceBy(HOUR_MS);
    const forced = await step.run({ refresh: true });
    expect(forced.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(forced.detailRequests).toHaveLength(8);
  });
});

describe('runSenateVotesStep: a stored vote that vanishes from a full-pass menu', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('is marked removed, counted once as removed, and keeps its row and positions', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    const positionsBefore = await step.storedPositions();
    step.clock().advanceBy(7 * DAY_MS);
    const full = await withDeletesForbidden(step.database.pool, ['votes', 'vote_positions'], () =>
      step.run({}, menuWithout244()),
    );

    expect(full.outcome.votes.since).toBeUndefined();
    expect(full.detailRequests).not.toContain(detailUrl(244));
    expect(full.outcome.votes.counts).toMatchObject({
      fetched: 7,
      unchanged: 7,
      removed: 1,
      skipped: 0,
    });
    const warning = full.logs.find(
      (line) => line.msg === 'Stored votes missing from the menu were marked removed',
    );
    expect(warning).toMatchObject({ sourceIds: [VANISHED_SOURCE_ID] });

    const votesAfter = await step.storedVotes();
    const vanished = votesAfter.find((vote) => vote.sourceId === VANISHED_SOURCE_ID);
    expect(vanished?.removedAt).not.toBeNull();
    expect(vanished?.id).toBe(votesBefore.find((vote) => vote.sourceId === VANISHED_SOURCE_ID)?.id);
    expect(votesAfter.filter((vote) => vote.sourceId !== VANISHED_SOURCE_ID)).toEqual(
      votesBefore.filter((vote) => vote.sourceId !== VANISHED_SOURCE_ID),
    );
    // Removal does not cascade: readers hide the positions through the removed vote.
    expect(await step.storedPositions()).toEqual(positionsBefore);
  });

  it('keeps its first mark on a repeated pass, and is restored in place once a menu lists it again', async () => {
    await step.run();
    await step.run({ refresh: true }, menuWithout244());
    const marked = (await step.storedVotes()).find((vote) => vote.sourceId === VANISHED_SOURCE_ID);
    expect(marked?.removedAt).not.toBeNull();

    step.clock().advanceBy(HOUR_MS);
    const repeated = await step.run({ refresh: true }, menuWithout244());
    expect(repeated.outcome.votes.counts.removed).toBe(0);
    expect((await step.storedVotes()).find((vote) => vote.sourceId === VANISHED_SOURCE_ID)).toEqual(
      marked,
    );

    // A newer menu lists it again (an older copy would be refused as stale).
    step.clock().advanceBy(HOUR_MS);
    const relisted = new Date('2026-09-27T00:00:00Z');
    const listedAgain = await step.run(
      { refresh: true },
      new Map([[MENU_119_2, menuServedAt(relisted)]]),
    );
    expect(listedAgain.detailRequests).toContain(detailUrl(244));
    expect(listedAgain.outcome.votes.counts).toMatchObject({ restored: 1, removed: 0 });
    const restored = (await step.storedVotes()).find(
      (vote) => vote.sourceId === VANISHED_SOURCE_ID,
    );
    expect(restored).toMatchObject({ id: marked?.id, removedAt: null });
  });

  it('is never marked by an incremental run, even on a 200 menu: it stays live and counts as skipped', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const laterMenu = new Date(MENU_LAST_MODIFIED.getTime() + HOUR_MS);
    const incremental = await step.run({}, new Map([[MENU_119_2, menuBefore244(laterMenu)]]));

    expect(incremental.outcome.votes.since).toBeDefined();
    expect(incremental.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: MENU_LAST_MODIFIED.toUTCString() },
    ]);
    // The window re-fetches 241 and 242; 244 is known but no longer listed.
    expect(incremental.outcome.votes.counts).toMatchObject({ fetched: 2, removed: 0, skipped: 6 });
    const stored = (await step.storedVotes()).find((vote) => vote.sourceId === VANISHED_SOURCE_ID);
    expect(stored?.removedAt).toBeNull();
  });

  it('is marked only within its own scope: other sessions and other sources are never covered', async () => {
    await step.run({ session: 1 });
    await step.run();
    // A House roll call of the same Congress and session number, as M1-04 stores them.
    await step.database.db.insert(votes).values({
      level: 'federal',
      chamber: 'house',
      source: 'congress_gov',
      sourceId: '119-2-123',
      sessionId: await ensureCongressSession(step.database.db, 119),
      rollCallNumber: 123,
      congressSession: 2,
      votedOn: '2026-09-24',
      question: 'On Passage',
      result: 'Passed',
    });

    const full = await step.run({ refresh: true }, menuWithout244());

    expect(full.outcome.votes.counts.removed).toBe(1);
    const removed = await step.database.db
      .select({ sourceId: votes.sourceId })
      .from(votes)
      .where(isNotNull(votes.removedAt));
    expect(removed).toEqual([{ sourceId: VANISHED_SOURCE_ID }]);
  });

  it('is reported by a dry run as removed, and nothing is marked', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    const dry = await step.run({ refresh: true, dryRun: true }, menuWithout244());
    expect(dry.outcome.votes.counts).toMatchObject({ removed: 1, skipped: 0 });
    expect(await step.storedVotes()).toEqual(votesBefore);
  });

  it('is never inferred from a menu that redirects: the run fails and marks nothing', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    const redirected = await step.run(
      { refresh: true },
      new Map([[MENU_119_2, serveRecorded(voteMenuUrl(120, 1))]]),
    );
    expect(redirected.outcome.votes).toMatchObject({ status: 'failed' });
    expect(redirected.outcome.votes.error?.context).toMatchObject({
      invariant: 'menu-unavailable',
    });
    expect(redirected.outcome.votes.counts.removed).toBe(0);
    expect(await step.storedVotes()).toEqual(votesBefore);
  });
});
