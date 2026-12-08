import { withDeletesForbidden } from '@just-us/db/testing';
import {
  createOperationalEventHook,
  createRecordingOperationalEventSink,
  OPERATIONAL_EVENT_LOG_MESSAGE,
} from '@just-us/shared';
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
  menuServedAt,
  menuWithout,
  type StepRun,
  useStepHarness,
} from './testing/step-harness.js';
import { serveRecorded, serveStatus } from './testing/test-http.js';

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

/** A hook that records every event, stamped by `clock`. */
function recordingHook(clock: { readonly now: () => number }) {
  const recorder = createRecordingOperationalEventSink();
  return { recorder, hook: createOperationalEventHook({ clock, sinks: [recorder.sink] }) };
}

/** The session run refused its menu (P5): it succeeded on the fallback plan, with one failed item. */
function expectFallback(run: StepRun, reason: string): void {
  expect(run.outcome.votes.status).toBe('succeeded');
  expect(run.outcome.votes.error).toBeNull();
  expect(run.outcome.votes.since).toBeInstanceOf(Date);
  expect(run.outcome.votes.counts).toMatchObject({
    removed: 0,
    failed: 1,
    failedByKind: { 'menu-lost-votes': 1 },
  });
  expect(run.logs).toContainEqual(
    expect.objectContaining({
      msg: 'Senate menu refused; continuing without marking',
      reason,
    }),
  );
}

describe('runSenateVotesStep: a refused menu falls back to a non-marking incremental plan (P5)', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('(a) an empty weekly menu marks nothing, records one failed item, and the next run retries the full pass', async () => {
    await step.run();
    const votesBefore = await step.storedVotes();
    step.clock().advanceBy(7 * DAY_MS);
    const refused = await withDeletesForbidden(
      step.database.pool,
      ['votes', 'vote_positions'],
      () => step.run({}, new Map([[MENU_119_2, emptyMenuServedAt(LATER_MENU)]])),
    );

    expect(refused.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expectFallback(refused, 'empty-menu');
    expect(refused.logs).toContainEqual(
      expect.objectContaining({
        msg: 'Senate menu refused; continuing without marking',
        menuEntries: 0,
        storedLiveVotes: 8,
        vanishedVotes: 8,
        override: null,
      }),
    );
    // An empty menu is not trusted: neither the watermark nor the stored Last-Modified moves.
    expect(refused.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);
    expect(refused.detailRequests).toEqual([]);
    expect(await step.storedVotes()).toEqual(votesBefore);
    const [first, fallbackRow] = await step.sessionRuns();
    expect(first).toMatchObject({ since: null, sourceModifiedAt: MENU_LAST_MODIFIED });
    expect(fallbackRow).toMatchObject({
      status: 'succeeded',
      watermark: MENU_LAST_MODIFIED,
      sourceModifiedAt: null,
      error: null,
    });
    // Not a full pass: the row's window is the fallback's (the last watermark minus one day).
    expect(fallbackRow?.since).toEqual(new Date(MENU_LAST_MODIFIED.getTime() - DAY_MS));
    expect(fallbackRow?.counts).toMatchObject({
      failed: 1,
      failedByKind: { 'menu-lost-votes': 1 },
    });

    // The refused run recorded no full pass, so the next run is the weekly full pass again.
    step.clock().advanceBy(HOUR_MS);
    const retried = await step.run();
    expect(retried.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(retried.outcome.votes).toMatchObject({
      status: 'succeeded',
      since: undefined,
      watermark: MENU_LAST_MODIFIED,
    });
    expect(retried.outcome.votes.counts).toMatchObject({ fetched: 8, unchanged: 8, removed: 0 });
    expect(retried.outcome.votes.counts).not.toHaveProperty('failedByKind');
  });

  it('(b) a menu older than the last TRUSTED menu is refused even when a held watermark is older still', async () => {
    // Vote 241 (23 Sep) fails, so the watermark is held at 23 Sep 04:00Z while the trusted menu's
    // Last-Modified stays 24 Sep 19:16:59Z. The old check compared with the watermark and would
    // have accepted a copy from 24 Sep 15:00Z; like with like, it is stale.
    const broken241 = new Map([[detailUrl(241), serveStatus(500)]]);
    const first = await step.run({}, broken241);
    expect(first.outcome.votes.watermark).toEqual(new Date('2026-09-23T04:00:00Z'));
    const votesBefore = await step.storedVotes();
    const staleCopy = new Date('2026-09-24T15:00:00Z');
    // A later instant, so the runs order by started_at.
    step.clock().advanceBy(HOUR_MS);
    const refused = await withDeletesForbidden(
      step.database.pool,
      ['votes', 'vote_positions'],
      () => step.run({ refresh: true }, new Map([[MENU_119_2, menuBefore244(staleCopy)]])),
    );

    expectFallback(refused, 'stale-menu');
    expect(refused.logs).toContainEqual(
      expect.objectContaining({
        msg: 'Senate menu refused; continuing without marking',
        menuLastModified: staleCopy.toISOString(),
        previousMenuLastModified: MENU_LAST_MODIFIED.toISOString(),
        override: '--allow-stale-menu',
      }),
    );
    // The fallback's window still re-fetched the failed vote (the known 241 and 242 are dated ≥ 22 Sep).
    expect(refused.detailRequests).toContain(detailUrl(241));
    const stored = await step.storedVotes();
    expect(stored.filter((vote) => vote.sourceId !== '119-2-00241')).toEqual(votesBefore);
    expect(stored.find((vote) => vote.sourceId === '119-2-00241')).toMatchObject({
      removedAt: null,
    });
    const [, fallbackRow] = await step.sessionRuns();
    expect(fallbackRow).toMatchObject({ status: 'succeeded', sourceModifiedAt: null });
  });

  it('(c) a refused weekly pass still loads the new vote; nothing is marked; the full pass is retried next run', async () => {
    const earlier = new Date('2026-09-24T15:00:00Z');
    await step.run({}, new Map([[MENU_119_2, menuBefore244(earlier)]]));
    expect((await step.storedVotes()).map((vote) => vote.rollCallNumber)).not.toContain(244);
    step.clock().advanceBy(7 * DAY_MS);
    // The weekly pass sees a menu with vote 244 new and six stored votes missing: too many.
    const refused = await step.run({}, new Map([[MENU_119_2, menuWithout(SIX_VOTES, LATER_MENU)]]));
    expectFallback(refused, 'too-many-vanished');
    expect(refused.outcome.votes.counts).toMatchObject({ inserted: 1 });
    expect(refused.detailRequests).toContain(detailUrl(244));
    const stored = await step.storedVotes();
    expect(stored.filter((vote) => vote.removedAt !== null)).toEqual([]);
    expect(stored.map((vote) => vote.rollCallNumber)).toContain(244);
    // A menu refused only for too many vanished votes is genuine and newer: its timestamps count.
    expect(refused.outcome.votes.watermark).toEqual(LATER_MENU);
    const [, fallbackRow] = await step.sessionRuns();
    expect(fallbackRow).toMatchObject({ sourceModifiedAt: LATER_MENU });
    expect(fallbackRow?.since).not.toBeNull();

    // The next menu is published after the refused one (menus only move forward).
    step.clock().advanceBy(HOUR_MS);
    const retried = await step.run(
      {},
      new Map([[MENU_119_2, menuServedAt(new Date('2026-10-04T00:00:00Z'))]]),
    );
    expect(retried.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
    expect(retried.outcome.votes).toMatchObject({ status: 'succeeded', since: undefined });
    expect(retried.outcome.votes.counts).toMatchObject({ removed: 0, failed: 0 });
  });

  it('(d) --allow-stale-menu completes the pass and stores the menu’s own Last-Modified', async () => {
    await step.run();
    const staleCopy = new Date('2026-09-24T15:00:00Z');
    step.clock().advanceBy(HOUR_MS);
    const accepted = await step.run(
      { refresh: true, allowStaleMenu: true },
      new Map([[MENU_119_2, menuBefore244(staleCopy)]]),
    );
    expect(accepted.outcome.votes).toMatchObject({ status: 'succeeded', since: undefined });
    expect(accepted.outcome.votes.counts).toMatchObject({ removed: 1, failed: 0 });
    const [, row] = await step.sessionRuns();
    expect(row).toMatchObject({ since: null, sourceModifiedAt: staleCopy });
    // The watermark never moves backwards.
    expect(accepted.outcome.votes.watermark).toEqual(MENU_LAST_MODIFIED);
  });

  it('stores the menu’s Last-Modified for a trusted 200, and null for a 304', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const notModified = await step.run();
    expect(notModified.menuRequests).toEqual([
      { url: MENU_119_2, ifModifiedSince: MENU_LAST_MODIFIED.toUTCString() },
    ]);
    const [first, second] = await step.sessionRuns();
    expect(first?.sourceModifiedAt).toEqual(MENU_LAST_MODIFIED);
    expect(second?.sourceModifiedAt).toBeNull();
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

    expectFallback(refused, 'too-many-vanished');
    expect(refused.logs).toContainEqual(
      expect.objectContaining({
        msg: 'Senate menu refused; continuing without marking',
        vanishedVotes: 6,
        vanishedVoteNumbers: [...SIX_VOTES],
        maxVanishedVotes: 5,
        override: '--max-vanished <n>',
      }),
    );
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
    expect(full.outcome.votes.counts.failed).toBe(0);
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

describe('runSenateVotesStep: refusals and outages reach the operational-event hook (M1-12 AC8)', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('an empty weekly menu emits exactly one menu-lost-votes warning; counts and exit stay as before', async () => {
    await step.run();
    step.clock().advanceBy(7 * DAY_MS);
    const { recorder, hook } = recordingHook(step.clock());
    const refused = await step.run(
      {},
      new Map([[MENU_119_2, emptyMenuServedAt(LATER_MENU)]]),
      hook,
    );
    expectFallback(refused, 'empty-menu');
    expect(recorder.events()).toEqual([
      expect.objectContaining({
        kind: 'menu-lost-votes',
        severity: 'warning',
        source: 'senate.gov',
        subject: 'menu 119-2',
        context: expect.objectContaining({
          scope: 'senate:votes:119-2',
          reason: 'empty-menu',
          storedLiveVotes: 8,
          override: null,
          fallbackSince: new Date(MENU_LAST_MODIFIED.getTime() - DAY_MS).toISOString(),
        }),
      }),
    ]);
    // With a hook supplied, nothing goes to the default logging sink.
    expect(refused.logs.filter((line) => line.msg === OPERATIONAL_EVENT_LOG_MESSAGE)).toEqual([]);
  });

  it('a redirecting menu with stored live votes emits one menu-unavailable critical event; the run still fails', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const { recorder, hook } = recordingHook(step.clock());
    const redirected = await step.run({}, MENU_REDIRECT, hook);
    expect(redirected.outcome.votes).toMatchObject({ status: 'failed', watermark: null });
    expect(recorder.events()).toEqual([
      expect.objectContaining({
        kind: 'menu-unavailable',
        severity: 'critical',
        source: 'senate.gov',
        subject: 'menu 119-2',
        summary: expect.stringContaining('menu-unavailable'),
        context: expect.objectContaining({
          scope: 'senate:votes:119-2',
          reason: 'redirect',
          location: FILE_NOT_FOUND,
          storedLiveVotes: 8,
        }),
      }),
    ]);
    const [, failedRow] = await step.sessionRuns();
    expect(failedRow).toMatchObject({ status: 'failed' });
  });

  it('a clean run and a session before its first vote emit nothing', async () => {
    const { recorder, hook } = recordingHook(step.clock());
    await step.run({}, MENU_REDIRECT, hook);
    await step.run({}, new Map(), hook);
    step.clock().advanceBy(HOUR_MS);
    await step.run({}, new Map(), hook);
    expect(recorder.events()).toEqual([]);
  });

  it('without a hook, the default logs one operational event line at error through the step logger', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const redirected = await step.run({}, MENU_REDIRECT);
    const lines = redirected.logs.filter((line) => line.msg === OPERATIONAL_EVENT_LOG_MESSAGE);
    expect(lines).toEqual([
      expect.objectContaining({
        level: 50,
        scope: 'senate:votes:119-2',
        operationalEvent: expect.objectContaining({
          kind: 'menu-unavailable',
          severity: 'critical',
          occurredAt: new Date(step.clock().now()).toISOString(),
        }),
      }),
    ]);
  });
});
