/**
 * Independent, end-to-end acceptance tests for `runSenateVotesStep`, covering the card's
 * incremental acceptance criterion and the implementer's attack list: the watermark holding across
 * a 304 then advancing on a 200 that lists a new vote number; a forced full pass compared by
 * content_sha256; an explicit `--since` full re-fetch that does not disturb the weekly schedule; a
 * congress that has not convened yet; the empty-database precondition (NoTrackedMembersError); the
 * transport breaker; and step-level idempotency. Derived from
 * docs/design/M1-05-senate-votes.md §4.1/§4.2/§4.6 and the card prompt, independent of the
 * implementer's senate-votes-step.*.integration.test.ts files (though it reuses the shared
 * `testing/` fixtures and harness, as the design's own test plan does).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { insertFederalLegislators, insertLisIdentifiers } from './testing/database-fixtures.js';
import { fixtureMenuXml, RECORDED_119_2_VOTE_NUMBERS } from './testing/fixture-votes.js';
import {
  DAY_MS,
  detailUrl,
  MENU_119_2,
  menuBefore244,
  useStepHarness,
} from './testing/step-harness.js';
import { serveStatus } from './testing/test-http.js';

/** The full 119-2 menu, served unconditionally with a caller-chosen Last-Modified. */
function fullMenuAt(lastModified: Date): () => Promise<Response> {
  return () =>
    Promise.resolve(
      new Response(fixtureMenuXml(119, 2), {
        status: 200,
        headers: { 'content-type': 'text/xml', 'last-modified': lastModified.toUTCString() },
      }),
    );
}

describe('runSenateVotesStep: acceptance — incremental sync and the watermark', () => {
  const step = useStepHarness();
  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('the watermark holds across a 304, then advances once a 200 lists a new vote number', async () => {
    const earlyDate = new Date('2026-09-20T00:00:00Z');
    const withoutRoutes = new Map([[MENU_119_2, menuBefore244(earlyDate)]]);

    // Run 1: first run for the scope is always a full pass; the trimmed (244-less) menu is fetched
    // unconditionally, and the watermark becomes earlyDate.
    const first = await step.run({}, withoutRoutes);
    expect(first.menuRequests[0]?.ifModifiedSince).toBeNull();
    expect(first.outcome.votes.watermark?.toISOString()).toBe(earlyDate.toISOString());
    expect(first.detailRequests).toHaveLength(7); // every recorded vote except 244

    // Run 2: nothing changed upstream. The mocked server treats If-Modified-Since === its own
    // Last-Modified as "not modified" (server-faithful conditional handling), so this is a 304.
    // The watermark must not move.
    const second = await step.run({}, withoutRoutes);
    expect(second.menuRequests[0]?.ifModifiedSince).toBe(earlyDate.toUTCString());
    expect(second.outcome.votes.watermark?.toISOString()).toBe(earlyDate.toISOString());

    // Run 3: the menu now includes 244 and is served with a later Last-Modified -> a 200. The new
    // vote number is fetched, and the watermark advances past the 304 runs.
    const laterDate = new Date('2026-09-25T00:00:00Z');
    const third = await step.run({}, new Map([[MENU_119_2, fullMenuAt(laterDate)]]));
    expect(third.detailRequests).toContain(detailUrl(244));
    expect(third.outcome.votes.counts.inserted).toBe(1);
    expect(third.outcome.votes.watermark?.toISOString()).toBe(laterDate.toISOString());
    expect(third.outcome.votes.watermark?.getTime()).toBeGreaterThan(earlyDate.getTime());
  });

  it('a forced full pass re-fetches every vote and compares by content_sha256, not by date', async () => {
    await step.run();
    const before = await step.storedVotes();
    step.clock().advanceBy(30 * DAY_MS); // long past the 7-day automatic cadence too
    const full = await step.run({ refresh: true });
    expect(full.menuRequests[0]?.ifModifiedSince).toBeNull(); // unconditional on a full pass
    expect(full.detailRequests).toHaveLength(8);
    expect(full.outcome.votes.counts).toMatchObject({ fetched: 8, updated: 0, unchanged: 8 });
    const after = await step.storedVotes();
    // Every vote kept its id and its content_sha256: a full pass of identical content rewrites
    // nothing.
    expect(after.map((vote) => [vote.sourceId, vote.id, vote.contentSha256]).toSorted()).toEqual(
      before.map((vote) => [vote.sourceId, vote.id, vote.contentSha256]).toSorted(),
    );
  });

  it('an explicit --since before the session re-fetches every known vote but leaves the weekly schedule alone', async () => {
    await step.run();
    const result = await step.run({ since: new Date('2020-01-01T00:00:00Z') });
    expect(result.outcome.votes.since).toBeDefined(); // NOT a full pass (ingest_runs.since is not null)
    expect(result.detailRequests).toHaveLength(8); // every known vote falls inside the window
    expect(result.outcome.votes.counts).toMatchObject({ unchanged: 8 });
  });

  it('a congress that has not convened yet answers with a redirect, not an error: zero counts, succeeded', async () => {
    const result = await step.run({ congress: 120, session: 1 });
    expect(result.outcome.votes.status).toBe('succeeded');
    expect(result.outcome.votes.counts).toMatchObject({
      fetched: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
    });
    expect(result.detailRequests).toEqual([]);
  });
});

describe('runSenateVotesStep: acceptance — idempotency', () => {
  const step = useStepHarness();
  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('running the step twice on identical fixtures yields identical ids, counts and timestamps', async () => {
    await step.run();
    const votesAfterFirst = await step.storedVotes();
    const positionsAfterFirst = await step.storedPositions();

    // Force a full pass so every vote (not just the previous day's window) is hash-compared, for
    // the strongest possible "a re-run changes nothing" statement.
    const second = await step.run({ refresh: true });

    const votesAfterSecond = await step.storedVotes();
    const positionsAfterSecond = await step.storedPositions();
    expect(second.outcome.votes.counts).toMatchObject({ inserted: 0, updated: 0, unchanged: 8 });
    expect(votesAfterSecond).toEqual(votesAfterFirst); // includes id and updatedAt: nothing was rewritten
    expect(positionsAfterSecond).toEqual(positionsAfterFirst);
  });

  it("an incremental re-run (no refresh) touches only the previous day's votes and skips the rest untouched", async () => {
    await step.run();
    const votesAfterFirst = await step.storedVotes();
    const second = await step.run(); // same clock: incremental, not a full pass
    expect(second.outcome.votes.counts).toMatchObject({ unchanged: 3, skipped: 5 });
    expect(await step.storedVotes()).toEqual(votesAfterFirst);
  });
});

describe('runSenateVotesStep: acceptance — attack list', () => {
  const step = useStepHarness();

  it('with no legislator having an lis identifier, the session fails and no vote is requested', async () => {
    // No insertFederalLegislators call: the database is empty, exactly as a fresh install is.
    const result = await step.run();
    expect(result.outcome.votes.status).toBe('failed');
    expect(result.outcome.votes.error?.code).toBe('INGEST_NO_TRACKED_MEMBERS');
    expect(result.detailRequests).toEqual([]);
  });

  it('5 consecutive transport failures trip the breaker and fail the session without exhausting every vote', async () => {
    await insertFederalLegislators(step.database.db);
    const failingRoutes = new Map(
      RECORDED_119_2_VOTE_NUMBERS.map(
        (voteNumber) => [detailUrl(voteNumber), serveStatus(500)] as const,
      ),
    );
    const result = await step.run({}, failingRoutes);
    expect(result.outcome.votes.status).toBe('failed');
    expect(result.outcome.votes.error?.code).toBe('INGEST_SOURCE_UNAVAILABLE');
    // The first 5 (ascending vote-number order: 9, 50, 73, 225, 228) are attempted and fail; the
    // remaining 3 (241, 242, 244) are never attempted once the breaker trips.
    expect(result.outcome.votes.counts).toMatchObject({ fetched: 0, failed: 5 });
    const attemptedNumbers = new Set(
      result.detailRequests.map((url) => Number(/vote_119_2_(\d+)\.xml/.exec(url)?.[1])),
    );
    expect(attemptedNumbers.has(244)).toBe(false);
    expect(attemptedNumbers.has(242)).toBe(false);
  });
});

describe('runSenateVotesStep: acceptance — dry run writes nothing', () => {
  const step = useStepHarness();

  it("every table's row count is unchanged, and no ingest_runs row is written, on a dry run", async () => {
    // Seed the lis identifiers a real crosswalk run would produce, without running the (real)
    // crosswalk, so the session's precondition passes without the dry run itself writing anything:
    // the whole point is to measure the dry run in isolation.
    const legislators = await insertFederalLegislators(step.database.db);
    await insertLisIdentifiers(step.database.db, [
      ['S391', legislators.get('Y000064') ?? ''],
      ['S429', legislators.get('B001299') ?? ''],
    ]);
    const before = await step.tableRowCounts();

    const result = await step.run({ dryRun: true });

    const after = await step.tableRowCounts();
    expect(result.outcome.votes.status).toBe('succeeded');
    // It still reports what WOULD happen: on an empty votes table, every planned vote is "inserted".
    expect(result.outcome.votes.counts.inserted).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });
});
