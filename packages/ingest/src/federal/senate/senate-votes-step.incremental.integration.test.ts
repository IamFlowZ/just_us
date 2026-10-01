import { legislativeSessions } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import {
  DAY_MS,
  detailUrl,
  HOUR_MS,
  MENU_119_2,
  MENU_LAST_MODIFIED,
  menuBefore244,
  useStepHarness,
} from './testing/step-harness.js';

describe('runSenateVotesStep: incremental runs', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('(b) an unchanged menu answers 304; only the since window is re-read and nothing is written', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    const positionsBefore = await step.storedPositions();
    step.clock().advanceBy(HOUR_MS);
    const second = await step.run();

    expect(second.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: MENU_LAST_MODIFIED.toUTCString() },
    ]);
    // since = watermark − 1 day = 2026-09-23T19:16:59Z → Eastern 2026-09-23: votes 241, 242, 244.
    expect(second.detailRequests).toEqual([detailUrl(241), detailUrl(242), detailUrl(244)]);
    expect(second.outcome.votes).toMatchObject({
      status: 'succeeded',
      since: new Date(MENU_LAST_MODIFIED.getTime() - DAY_MS),
      watermark: MENU_LAST_MODIFIED,
    });
    expect(second.outcome.votes.counts).toMatchObject({
      fetched: 3,
      unchanged: 3,
      inserted: 0,
      updated: 0,
      skipped: 5,
      failed: 0,
      restored: 0,
      removed: 0,
    });
    // No write at all: updated_at and position ids are untouched.
    expect(await step.storedVotes()).toEqual(votesBefore);
    expect(await step.storedPositions()).toEqual(positionsBefore);
    expect((await step.sessionRuns()).map((row) => row.since)).toEqual([
      null,
      new Date(MENU_LAST_MODIFIED.getTime() - DAY_MS),
    ]);
  });

  it('(c) a new vote number on the menu is fetched as new, plus the window, and nothing else', async () => {
    const earlierMenu = new Date('2026-09-24T15:00:00Z');
    await step.run({}, new Map([[MENU_119_2, menuBefore244(earlierMenu)]]));
    expect((await step.storedVotes()).map((vote) => vote.rollCallNumber)).not.toContain(244);
    step.clock().advanceBy(HOUR_MS);
    const second = await step.run();

    expect(second.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: earlierMenu.toUTCString() },
    ]);
    expect(second.detailRequests).toEqual([detailUrl(241), detailUrl(242), detailUrl(244)]);
    // Vote 244 is the first vote on H.Con.Res. 89, so its partial bill is created now.
    expect(second.outcome.votes.counts).toMatchObject({
      fetched: 3,
      inserted: 1,
      unchanged: 2,
      billsCreated: 1,
    });
    expect(second.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);
  });

  it('(e) an explicit --since re-fetches every known vote without resetting the weekly schedule', async () => {
    await step.run();
    await step.run({ session: 1 });
    step.clock().advanceBy(HOUR_MS);
    const since = new Date('2025-01-01T00:00:00Z');
    const session2 = await step.run({ since });
    const session1 = await step.run({ session: 1, since });

    expect(session2.detailRequests).toHaveLength(8);
    expect(session2.outcome.votes.counts).toMatchObject({ fetched: 8, unchanged: 8 });
    expect(session1.detailRequests).toEqual([detailUrl(15, 1)]);
    expect(session1.outcome.votes.counts).toMatchObject({ fetched: 1, unchanged: 1 });
    expect((await step.sessionRuns()).map((row) => row.since)).toEqual([null, since]);
    expect((await step.sessionRuns('senate:votes:119-1')).map((row) => row.since)).toEqual([
      null,
      since,
    ]);
    // The explicit since never lowers the watermark.
    expect(session2.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);

    // Session 1 is not the latest session, so eight days later it stays incremental (304, window empty).
    step.clock().advanceBy(8 * DAY_MS);
    const later = await step.run({ session: 1 });
    expect(later.menuRequests[0]?.ifModifiedSince).not.toBeNull();
    expect(later.detailRequests).toEqual([]);
    expect(later.outcome.votes.counts).toMatchObject({ fetched: 0, skipped: 1 });
  });

  it('(e′) a Congress whose menus do not exist yet: succeeded, zero counts, session row created', async () => {
    step.clock().setTo(new Date('2028-02-01T12:00:00Z'));
    const session1 = await step.run({ congress: 120, session: 1 });
    const session2 = await step.run({ congress: 120, session: 2 });
    for (const run of [session1, session2]) {
      expect(run.outcome.votes.status).toBe('succeeded');
      expect(run.outcome.votes.counts).toMatchObject({
        fetched: 0,
        inserted: 0,
        skipped: 0,
        failed: 0,
      });
      expect(run.detailRequests).toEqual([]);
    }
    expect(await step.sessionRuns('senate:votes:120-1')).toEqual([
      expect.objectContaining({ status: 'succeeded', watermark: null }),
    ]);
    expect(await step.sessionRuns('senate:votes:120-2')).toHaveLength(1);
    const sessions = await step.database.db
      .select()
      .from(legislativeSessions)
      .where(eq(legislativeSessions.identifier, '120'));
    expect(sessions).toEqual([
      expect.objectContaining({ name: '120th Congress', startOn: '2027-01-03' }),
    ]);
  });
});
