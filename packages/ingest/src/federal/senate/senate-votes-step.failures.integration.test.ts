import { beforeEach, describe, expect, it } from 'vitest';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import { RECORDED_119_2_VOTE_NUMBERS } from './testing/fixture-votes.js';
import {
  detailUrl,
  HOUR_MS,
  MENU_119_2,
  MENU_LAST_MODIFIED,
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

  it('(f′) a detail failing with 500 ×4 is counted failed and holds the watermark', async () => {
    const first = await step.run({}, new Map([[detailUrl(50), serveStatus(500)]]));
    expect(first.outcome.votes.status).toBe('succeeded');
    expect(first.outcome.votes.counts).toMatchObject({ fetched: 7, inserted: 7, failed: 1 });
    expect(first.detailRequests.filter((url) => url === detailUrl(50))).toHaveLength(4);
    expect(first.outcome.votes.watermark).toEqual(new Date('2026-03-10T04:00:00Z'));
    expect(
      first.logs.some((line) => line.msg === 'item failed' && line.key === '119-2-00050'),
    ).toBe(true);

    step.clock().advanceBy(HOUR_MS);
    const second = await step.run();
    expect(second.detailRequests[0]).toBe(detailUrl(50));
    expect(second.outcome.votes.counts).toMatchObject({ inserted: 1, failed: 0 });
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
