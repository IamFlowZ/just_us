import { beforeEach, describe, expect, it } from 'vitest';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import { RECORDED_119_2_VOTE_NUMBERS } from './testing/fixture-votes.js';
import {
  DAY_MS,
  detailUrl,
  HOUR_MS,
  MENU_119_1,
  MENU_119_1_LAST_MODIFIED,
  MENU_119_2,
  MENU_LAST_MODIFIED,
  STEP_TEST_START,
  useStepHarness,
} from './testing/step-harness.js';
import { serveRecorded, serveStatus } from './testing/test-http.js';

describe('runSenateVotesStep: failures', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('(f) an unpublished detail (301) is skipped and holds the watermark; the next run retries it', async () => {
    const first = await step.run(
      {},
      new Map([[detailUrl(244), serveRecorded(new URL(detailUrl(999)))]]),
    );
    const hold = new Date('2026-09-24T04:00:00Z');
    expect(first.outcome.votes.counts).toMatchObject({
      fetched: 7,
      inserted: 7,
      skipped: 1,
      failed: 0,
    });
    expect(first.outcome.votes.watermark).toEqual(hold);
    expect((await step.storedVotes()).map((vote) => vote.rollCallNumber)).not.toContain(244);

    step.clock().advanceBy(HOUR_MS);
    const second = await step.run();
    expect(second.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: hold.toUTCString() }]);
    expect(second.detailRequests).toContain(detailUrl(244));
    expect(second.outcome.votes.counts).toMatchObject({ inserted: 1, skipped: 5 });
    expect(second.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);
  });

  it('(f′) a detail failing with 500 ×4 is counted failed and holds the watermark at its date', async () => {
    // Vote 242 (24 Sep) is within the 7-day hold cap of the clock (27 Sep): its hold is active.
    const first = await step.run({}, new Map([[detailUrl(242), serveStatus(500)]]));
    expect(first.outcome.votes.status).toBe('succeeded');
    expect(first.outcome.votes.counts).toMatchObject({
      fetched: 7,
      inserted: 7,
      failed: 1,
      failedByKind: { HTTP_RETRY_EXHAUSTED: 1 },
    });
    expect(first.outcome.votes.counts).not.toHaveProperty('holdsExpired');
    expect(first.detailRequests.filter((url) => url === detailUrl(242))).toHaveLength(4);
    expect(first.outcome.votes.watermark).toEqual(new Date('2026-09-24T04:00:00Z'));
    expect(
      first.logs.some((line) => line.msg === 'ingest item failed' && line.key === '119-2-00242'),
    ).toBe(true);

    step.clock().advanceBy(HOUR_MS);
    const second = await step.run();
    expect(second.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: new Date('2026-09-24T04:00:00Z').toUTCString() },
    ]);
    expect(second.detailRequests).toContain(detailUrl(242));
    expect(second.outcome.votes.counts).toMatchObject({ inserted: 1, failed: 0 });
  });

  it('(f″) a failure older than the 7-day cap no longer holds the watermark (P1), yet the vote is retried as new', async () => {
    // Vote 50 (10 Mar) failed on a run of 27 Sep: its hold expired at once and is reported.
    const first = await step.run({}, new Map([[detailUrl(50), serveStatus(500)]]));
    expect(first.outcome.votes.counts).toMatchObject({ inserted: 7, failed: 1, holdsExpired: 1 });
    expect(first.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);
    expect(first.logs).toContainEqual(
      expect.objectContaining({
        msg: 'watermark hold expired',
        scope: 'senate:votes:119-2',
        holds: [{ key: '119-2-00050', at: '2026-03-10T04:00:00.000Z' }],
      }),
    );
    const [row] = await step.sessionRuns();
    expect(row?.counts).toMatchObject({
      holdsExpired: 1,
      // M1-12: QA keeps the expiry on record from this instant until a run re-covers it.
      holdsExpiredOldestAt: '2026-03-10T04:00:00.000Z',
      failedByKind: { HTTP_RETRY_EXHAUSTED: 1 },
    });

    // The watermark passed the menu, so the next incremental run gets a 304 and cannot see the
    // never-stored vote; the weekly full pass, a changed menu (where it is "new") or an explicit
    // --since (an unconditional menu, tested below) retries it.
    step.clock().advanceBy(HOUR_MS);
    const second = await step.run();
    expect(second.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: MENU_LAST_MODIFIED.toUTCString() },
    ]);
    expect(second.detailRequests).not.toContain(detailUrl(50));
    step.clock().setTo(new Date(STEP_TEST_START.getTime() + 7 * DAY_MS));
    const weekly = await step.run();
    expect(weekly.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(weekly.detailRequests).toContain(detailUrl(50));
    expect(weekly.outcome.votes.counts).toMatchObject({ inserted: 1, failed: 0 });
  });

  it('a vote failing on every run holds the watermark for 7 days, then expires and the weekly pass re-fetches it', async () => {
    // Vote 244 (24 Sep, Eastern midnight 04:00Z) fails its tally invariant on every run.
    const detail244 = serveRecorded(new URL(detailUrl(244)));
    const tallyBroken = async (): Promise<Response> => {
      const text = (await (await detail244()).text()).replace('<yeas>49</yeas>', '<yeas>48</yeas>');
      return new Response(text, { status: 200, headers: { 'content-type': 'text/xml' } });
    };
    const broken = new Map([[detailUrl(244), tallyBroken]]);
    const hold = new Date('2026-09-24T04:00:00Z');
    const first = await step.run({}, broken);
    expect(first.outcome.votes.watermark).toEqual(hold);
    expect(first.outcome.votes.counts).toMatchObject({
      failed: 1,
      failedByKind: { 'tally-mismatch': 1 },
    });

    // Six days later the hold is still active.
    step.clock().setTo(new Date('2026-09-30T12:00:00Z'));
    const held = await step.run({}, broken);
    expect(held.outcome.votes.watermark).toEqual(hold);
    expect(held.outcome.votes.counts).not.toHaveProperty('holdsExpired');

    // Past 7 days (01 Oct 04:00Z) it expires: logged, counted, and the watermark advances.
    step.clock().setTo(new Date('2026-10-01T04:00:00.001Z'));
    const expired = await step.run({}, broken);
    expect(expired.outcome.votes.counts).toMatchObject({ failed: 1, holdsExpired: 1 });
    expect(expired.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);

    // The menu is unchanged (304) and 244 was never stored, so an incremental run leaves it alone…
    step.clock().setTo(new Date('2026-10-01T05:00:00Z'));
    const quiet = await step.run({}, broken);
    expect(quiet.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: MENU_LAST_MODIFIED.toUTCString() },
    ]);
    expect(quiet.detailRequests).not.toContain(detailUrl(244));
    expect(quiet.outcome.votes.counts.failed).toBe(0);

    // …until the weekly full pass, 7 days after the first run, re-fetches every menu vote.
    step.clock().setTo(new Date('2026-10-04T12:00:00Z'));
    const weekly = await step.run({}, broken);
    expect(weekly.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(weekly.detailRequests).toContain(detailUrl(244));
    expect(weekly.outcome.votes.counts).toMatchObject({ failed: 1, holdsExpired: 1 });
    expect(weekly.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);
  });

  it('after its hold expires, a never-stored vote is invisible to a 304 run; an explicit --since fetches the menu unconditionally and loads it', async () => {
    // Vote 242 (24 Sep, Eastern midnight 04:00Z) fails with HttpRetryExhausted (500 ×4) until fixed.
    const broken242 = new Map([[detailUrl(242), serveStatus(500)]]);
    const hold = new Date('2026-09-24T04:00:00Z');
    const first = await step.run({}, broken242);
    expect(first.outcome.votes.counts).toMatchObject({
      inserted: 7,
      failed: 1,
      failedByKind: { HTTP_RETRY_EXHAUSTED: 1 },
    });
    expect(first.outcome.votes.watermark).toEqual(hold);

    // Past the 7-day cap (and before the weekly full pass of 4 Oct) the vote still fails: the hold
    // expires and the watermark moves on to the menu's Last-Modified.
    step.clock().setTo(new Date(hold.getTime() + 7 * DAY_MS + HOUR_MS));
    const expired = await step.run({}, broken242);
    expect(expired.detailRequests).toContain(detailUrl(242));
    expect(expired.outcome.votes.counts).toMatchObject({
      failed: 1,
      failedByKind: { HTTP_RETRY_EXHAUSTED: 1 },
      holdsExpired: 1,
    });
    expect(expired.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);

    // Fixed upstream. A run without --since is conditional: 304, so only the window of known votes
    // is re-read, and 242 (never stored) stays missing.
    step.clock().advanceBy(HOUR_MS);
    const routine = await step.run();
    expect(routine.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: MENU_LAST_MODIFIED.toUTCString() },
    ]);
    expect(routine.detailRequests).toEqual([detailUrl(241), detailUrl(244)]);
    expect(routine.outcome.votes.counts).toMatchObject({
      fetched: 2,
      unchanged: 2,
      inserted: 0,
      failed: 0,
    });
    expect((await step.storedVotes()).map((vote) => vote.rollCallNumber)).not.toContain(242);

    // An explicit --since fetches the menu unconditionally: 242 is "new" again and loads.
    step.clock().advanceBy(HOUR_MS);
    const since = new Date('2026-09-20T00:00:00Z');
    const recovered = await step.run({ since });
    expect(recovered.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(recovered.detailRequests).toEqual([detailUrl(241), detailUrl(242), detailUrl(244)]);
    expect(recovered.outcome.votes).toMatchObject({
      status: 'succeeded',
      since,
      watermark: MENU_LAST_MODIFIED,
    });
    expect(recovered.outcome.votes.counts).toMatchObject({
      fetched: 3,
      inserted: 1,
      unchanged: 2,
      failed: 0,
    });
    expect((await step.storedVotes()).map((vote) => vote.rollCallNumber)).toContain(242);
  });

  it('a closed session (no weekly full pass): a historical failure expires at once, 304 runs never see it, an explicit --since loads it', async () => {
    // A fresh load of 119-1 (a full pass): vote 15 (24 Jan 2025) fails with HttpRetryExhausted. Its
    // hold is far older than the cap, so it expires on this first run and the watermark moves to
    // the menu's Last-Modified.
    const first = await step.run({ session: 1 }, new Map([[detailUrl(15, 1), serveStatus(500)]]));
    expect(first.menuRequests).toEqual([{ url: MENU_119_1, ifModifiedSince: null }]);
    expect(first.outcome.votes).toMatchObject({
      status: 'succeeded',
      watermark: MENU_119_1_LAST_MODIFIED,
    });
    expect(first.outcome.votes.counts).toMatchObject({
      fetched: 0,
      inserted: 0,
      failed: 1,
      failedByKind: { HTTP_RETRY_EXHAUSTED: 1 },
      holdsExpired: 1,
    });
    expect(first.logs).toContainEqual(
      expect.objectContaining({
        msg: 'watermark hold expired',
        scope: 'senate:votes:119-1',
        holds: [{ key: '119-1-00015', at: '2025-01-24T05:00:00.000Z' }],
      }),
    );

    // Eight days later, fixed upstream. 119-1 is not the latest session, so no full pass is due:
    // the conditional menu answers 304, the vote is not planned, and the run reports no failure.
    step.clock().advanceBy(8 * DAY_MS);
    const routine = await step.run({ session: 1 });
    expect(routine.menuRequests).toEqual([
      { url: MENU_119_1, ifModifiedSince: MENU_119_1_LAST_MODIFIED.toUTCString() },
    ]);
    expect(routine.detailRequests).toEqual([]);
    expect(routine.outcome.votes.counts).toMatchObject({ fetched: 0, inserted: 0, failed: 0 });
    expect(await step.storedVotes()).toEqual([]);

    // An explicit --since fetches the menu unconditionally and loads the vote; the row keeps its
    // since (not a full pass) and the trusted menu's Last-Modified.
    step.clock().advanceBy(HOUR_MS);
    const since = new Date('2025-01-01T00:00:00Z');
    const recovered = await step.run({ session: 1, since });
    expect(recovered.menuRequests).toEqual([{ url: MENU_119_1, ifModifiedSince: null }]);
    expect(recovered.detailRequests).toEqual([detailUrl(15, 1)]);
    expect(recovered.outcome.votes).toMatchObject({
      status: 'succeeded',
      since,
      watermark: MENU_119_1_LAST_MODIFIED,
    });
    expect(recovered.outcome.votes.counts).toMatchObject({ fetched: 1, inserted: 1, failed: 0 });
    expect((await step.storedVotes()).map((vote) => vote.sourceId)).toEqual(['119-1-00015']);
    expect((await step.sessionRuns('senate:votes:119-1')).at(-1)).toMatchObject({
      status: 'succeeded',
      since,
      sourceModifiedAt: MENU_119_1_LAST_MODIFIED,
    });
  });

  it('stops after five consecutive transport failures and fails the session run', async () => {
    const failing = new Map(
      RECORDED_119_2_VOTE_NUMBERS.map(
        (voteNumber) => [detailUrl(voteNumber), serveStatus(503)] as const,
      ),
    );
    const broken = await step.run({}, failing);
    expect(broken.outcome.votes).toMatchObject({ status: 'failed', watermark: null });
    expect(broken.outcome.votes.error?.code).toBe('INGEST_SOURCE_UNAVAILABLE');
    expect(broken.outcome.votes.counts).toMatchObject({ failed: 5, inserted: 0 });
    expect(new Set(broken.detailRequests)).toEqual(
      new Set(RECORDED_119_2_VOTE_NUMBERS.slice(0, 5).map((voteNumber) => detailUrl(voteNumber))),
    );
    const [row] = await step.sessionRuns();
    expect(row).toMatchObject({ status: 'failed', watermark: null });
    expect(row?.error?.startsWith('INGEST_SOURCE_UNAVAILABLE: 5 consecutive items failed')).toBe(
      true,
    );
    // The other session still runs.
    expect((await step.run({ session: 1 })).outcome.votes.status).toBe('succeeded');
  });

  it('fails only the vote whose detail breaks an invariant', async () => {
    const detail244 = serveRecorded(new URL(detailUrl(244)));
    const tallyBroken = async (): Promise<Response> => {
      const text = (await (await detail244()).text()).replace('<yeas>49</yeas>', '<yeas>48</yeas>');
      return new Response(text, { status: 200, headers: { 'content-type': 'text/xml' } });
    };
    const run = await step.run({}, new Map([[detailUrl(244), tallyBroken]]));
    expect(run.outcome.votes.status).toBe('succeeded');
    expect(run.outcome.votes.counts).toMatchObject({ inserted: 7, failed: 1 });
    expect(run.outcome.votes.watermark).toEqual(new Date('2026-09-24T04:00:00Z'));
  });
});
