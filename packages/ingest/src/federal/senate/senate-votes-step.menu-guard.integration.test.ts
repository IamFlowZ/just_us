import { withDeletesForbidden } from '@just-us/db/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { voteMenuUrl } from './senate-gov-urls.js';
import { ZERO_SENATE_VOTES_COUNTS } from './senate-votes-session.js';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import {
  DAY_MS,
  detailUrl,
  emptyMenuServedAt,
  HOUR_MS,
  MENU_119_2,
  MENU_LAST_MODIFIED,
  menuBefore244,
  menuWithout,
  type StepRun,
  useStepHarness,
} from './testing/step-harness.js';
import { serveRecorded } from './testing/test-http.js';

/** senate.gov's answer for a menu that does not exist: the recorded 302 to file_not_found.htm. */
const MENU_REDIRECT = new Map([[MENU_119_2, serveRecorded(voteMenuUrl(120, 1))]]);
const FILE_NOT_FOUND =
  'https://www.senate.gov/pagelayout/general/one_item_and_teasers/file_not_found.htm';

/** A menu published after the recorded one (a later Last-Modified), as a real next menu would be. */
const LATER_MENU = new Date('2026-10-03T00:00:00Z');
/** Five recorded votes: the most one full pass may mark removed by default. */
const FIVE_VOTES = [9, 50, 73, 225, 228] as const;
/** One more than that. */
const SIX_VOTES = [...FIVE_VOTES, 241] as const;

function sourceIdOf(voteNumber: number): string {
  return `119-2-${String(voteNumber).padStart(5, '0')}`;
}

/** The session run refused its menu: failed, nothing fetched or counted, no watermark written. */
function expectRefused(run: StepRun, reason: string): void {
  expect(run.outcome.votes).toMatchObject({ status: 'failed', watermark: null });
  expect(run.outcome.votes.error).toMatchObject({
    code: 'INGEST_SOURCE_DATA',
    context: { invariant: 'menu-lost-votes', reason },
  });
  expect(run.outcome.votes.counts).toEqual(ZERO_SENATE_VOTES_COUNTS);
  expect(run.detailRequests).toEqual([]);
}

describe('runSenateVotesStep: a menu that would lose stored votes is refused', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('(a) an empty weekly menu fails the run: nothing is marked, and the next run retries the full pass', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    step.clock().advanceBy(7 * DAY_MS);
    const refused = await withDeletesForbidden(
      step.database.pool,
      ['votes', 'vote_positions'],
      () => step.run({}, new Map([[MENU_119_2, emptyMenuServedAt(LATER_MENU)]])),
    );

    expect(refused.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expectRefused(refused, 'empty-menu');
    expect(refused.outcome.votes.error?.context).toMatchObject({
      menuEntries: 0,
      storedLiveVotes: 8,
      vanishedVotes: 8,
    });
    expect(await step.storedVotes()).toEqual(votesBefore);
    const [, failedRow] = await step.sessionRuns();
    expect(failedRow).toMatchObject({ status: 'failed', since: null, watermark: null });
    expect(failedRow?.error).toMatch(
      /^INGEST_SOURCE_DATA: senate\.gov senate-vote-menu menu 119-2: menu-lost-votes: the menu lists no vote/,
    );

    // The failed run recorded no full pass, so the next run is the weekly full pass again.
    step.clock().advanceBy(HOUR_MS);
    const retried = await step.run();
    expect(retried.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(retried.outcome.votes).toMatchObject({
      status: 'succeeded',
      since: undefined,
      watermark: MENU_LAST_MODIFIED,
    });
    expect(retried.outcome.votes.counts).toMatchObject({ fetched: 8, unchanged: 8, removed: 0 });
  });

  it('(b) a stale menu (older than the last watermark) is refused, and the watermark holds', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    // An older copy of the menu, from before vote 244 was listed: trusted, it would mark 244.
    const staleCopy = new Date('2026-09-24T15:00:00Z');
    const refused = await step.run(
      { refresh: true },
      new Map([[MENU_119_2, menuBefore244(staleCopy)]]),
    );

    expectRefused(refused, 'stale-menu');
    expect(refused.outcome.votes.error?.context).toMatchObject({
      menuLastModified: staleCopy.toISOString(),
      previousWatermark: MENU_LAST_MODIFIED.toISOString(),
      vanishedVotes: 1,
    });
    expect(await step.storedVotes()).toEqual(votesBefore);

    // The next run still starts from the last successful watermark.
    step.clock().advanceBy(HOUR_MS);
    const next = await step.run();
    expect(next.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: MENU_LAST_MODIFIED.toUTCString() },
    ]);
    expect(next.outcome.votes.status).toBe('succeeded');
  });
});

describe('runSenateVotesStep: how many stored votes one full pass may mark removed', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('marks up to five votes that legitimately vanish from the menu', async () => {
    await step.run();
    const full = await step.run(
      { refresh: true },
      new Map([[MENU_119_2, menuWithout(FIVE_VOTES, LATER_MENU)]]),
    );

    expect(full.outcome.votes.status).toBe('succeeded');
    expect(full.detailRequests).toEqual([detailUrl(241), detailUrl(242), detailUrl(244)]);
    expect(full.outcome.votes.counts).toMatchObject({ fetched: 3, unchanged: 3, removed: 5 });
    const stored = await step.storedVotes();
    expect(stored.filter((vote) => vote.removedAt !== null).map((vote) => vote.sourceId)).toEqual(
      FIVE_VOTES.map(sourceIdOf),
    );
    expect(full.outcome.votes.watermark).toEqual(LATER_MENU);
  });

  it('refuses a full pass that would mark a sixth, and marks none of them', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    const refused = await withDeletesForbidden(
      step.database.pool,
      ['votes', 'vote_positions'],
      () =>
        step.run({ refresh: true }, new Map([[MENU_119_2, menuWithout(SIX_VOTES, LATER_MENU)]])),
    );

    expectRefused(refused, 'too-many-vanished');
    expect(refused.outcome.votes.error?.context).toMatchObject({
      vanishedVotes: 6,
      vanishedVoteNumbers: [...SIX_VOTES],
      maxVanishedVotes: 5,
    });
    expect(await step.storedVotes()).toEqual(votesBefore);
  });

  it('follows a raised threshold passed in the step options', async () => {
    await step.run();
    const full = await step.run(
      { refresh: true, maxVanishedVotesPerFullPass: 6 },
      new Map([[MENU_119_2, menuWithout(SIX_VOTES, LATER_MENU)]]),
    );
    expect(full.outcome.votes.status).toBe('succeeded');
    expect(full.outcome.votes.counts.removed).toBe(6);
  });

  it('rejects an invalid threshold before anything runs', async () => {
    await expect(step.run({ maxVanishedVotesPerFullPass: -1 })).rejects.toThrow(RangeError);
    await expect(step.run({ maxVanishedVotesPerFullPass: 2.5 })).rejects.toThrow(RangeError);
    expect(await step.sessionRuns()).toEqual([]);
  });
});

describe('runSenateVotesStep: a menu that redirects', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('fails the weekly full pass of a scope with stored votes, which the next run retries', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    step.clock().advanceBy(7 * DAY_MS);
    const redirected = await step.run({}, MENU_REDIRECT);

    expect(redirected.outcome.votes).toMatchObject({ status: 'failed', watermark: null });
    expect(redirected.outcome.votes.error).toMatchObject({
      code: 'INGEST_SOURCE_DATA',
      context: {
        invariant: 'menu-unavailable',
        reason: 'redirect',
        location: FILE_NOT_FOUND,
        storedLiveVotes: 8,
      },
    });
    expect(redirected.outcome.votes.counts).toEqual(ZERO_SENATE_VOTES_COUNTS);
    expect(redirected.detailRequests).toEqual([]);
    expect(await step.storedVotes()).toEqual(votesBefore);
    const [, failedRow] = await step.sessionRuns();
    expect(failedRow).toMatchObject({ status: 'failed', since: null, watermark: null });
    expect(failedRow?.error).toBe(
      `INGEST_SOURCE_DATA: senate.gov senate-vote-menu menu 119-2: menu-unavailable: the menu is not found (HTTP 302 to ${FILE_NOT_FOUND}), yet the scope has 8 stored live votes`,
    );

    // Not recorded as the week's full pass: the next run is the full pass again.
    step.clock().advanceBy(HOUR_MS);
    const retried = await step.run();
    expect(retried.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(retried.outcome.votes).toMatchObject({ status: 'succeeded', since: undefined });
  });

  it('fails an incremental run of a scope with stored votes, and the watermark holds', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const redirected = await step.run({}, MENU_REDIRECT);
    expect(redirected.outcome.votes.since).toBeDefined();
    expect(redirected.outcome.votes).toMatchObject({ status: 'failed', watermark: null });

    step.clock().advanceBy(HOUR_MS);
    const next = await step.run();
    expect(next.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: MENU_LAST_MODIFIED.toUTCString() },
    ]);
    expect(next.outcome.votes.status).toBe('succeeded');
  });

  it('is a clean no-op for a scope with no stored votes (a session before its first vote)', async () => {
    const empty = await step.run({}, MENU_REDIRECT);
    expect(empty.outcome.votes).toMatchObject({
      status: 'succeeded',
      since: undefined,
      watermark: null,
      error: null,
    });
    expect(empty.outcome.votes.counts).toEqual(ZERO_SENATE_VOTES_COUNTS);
    expect(empty.detailRequests).toEqual([]);
    expect(await step.sessionRuns()).toEqual([
      expect.objectContaining({ status: 'succeeded', since: null, watermark: null, error: null }),
    ]);
    expect(await step.storedVotes()).toEqual([]);
  });
});
