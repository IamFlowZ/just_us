/**
 * Test support for the step integration tests: one isolated database, a hand-moved clock, and a
 * runner that replays the recorded exchanges (with server-faithful If-Modified-Since handling) and
 * records every senate.gov request.
 */
import { ingestRuns, votePositions, votes } from '@just-us/db';
import {
  listSchemaTableNames,
  type TestDatabaseAccess,
  useTestDatabase,
} from '@just-us/db/testing';
import type { OperationalEventHook } from '@just-us/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { beforeEach } from 'vitest';
import { formatPaddedVoteNumber, rollCallVoteUrl, voteMenuUrl } from '../senate-gov-urls.js';
import {
  runSenateVotesStep,
  type SenateVotesOutcome,
  type SenateVotesStepOptions,
} from '../senate-votes-step.js';
import { type CapturedLogLine, createCapturingLogger } from './database-fixtures.js';
import { fixtureMenuXml } from './fixture-votes.js';
import {
  conditionalFetch,
  createManualClock,
  createTestHttpClient,
  type ManualClock,
  type ObservedRequest,
  observeRequests,
  replayFixtures,
  routeFetch,
} from './test-http.js';

/** Every step test starts here (after the recorded 119-2 menu's Last-Modified). */
export const STEP_TEST_START = new Date('2026-09-27T12:00:00Z');
/** Last-Modified of the recorded 119-2 menu. */
export const MENU_LAST_MODIFIED = new Date('Thu, 24 Sep 2026 19:16:59 GMT');
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
/** The 119-2 menu URL. */
export const MENU_119_2 = voteMenuUrl(119, 2).href;
/** The 119-1 menu URL (a closed session: one recorded vote, 00015 of 24 Jan 2025). */
export const MENU_119_1 = voteMenuUrl(119, 1).href;
/** Last-Modified of the recorded 119-1 menu. */
export const MENU_119_1_LAST_MODIFIED = new Date('Mon, 24 Aug 2026 14:22:32 GMT');

/** A 119th-Congress detail URL. */
export function detailUrl(voteNumber: number, session: 1 | 2 = 2): string {
  return rollCallVoteUrl(119, session, voteNumber).href;
}

/** What one step invocation did, as seen from outside. */
export interface StepRun {
  readonly outcome: SenateVotesOutcome;
  readonly menuRequests: readonly ObservedRequest[];
  readonly detailRequests: readonly string[];
  readonly logs: readonly CapturedLogLine[];
}

/** Serves menu XML with a caller-chosen Last-Modified (200; `conditionalFetch` may answer 304). */
function serveMenuXml(text: string, lastModified: Date): () => Promise<Response> {
  return () =>
    Promise.resolve(
      new Response(text, {
        status: 200,
        headers: { 'content-type': 'text/xml', 'last-modified': lastModified.toUTCString() },
      }),
    );
}

/** One `<vote>` block of the recorded menu, with the whitespace that follows it. */
function menuVoteBlock(voteNumber: number): RegExp {
  const padded = formatPaddedVoteNumber(voteNumber);
  return new RegExp(
    String.raw`[ \t]*<vote>\s*<vote_number>${padded}<\/vote_number>[\s\S]*?<\/vote>\s*`,
  );
}

/** The recorded 119-2 menu without the given votes, served with `lastModified`. */
export function menuWithout(
  voteNumbers: readonly number[],
  lastModified: Date,
): () => Promise<Response> {
  const text = voteNumbers.reduce(
    (menu, voteNumber) => {
      const trimmed = menu.replace(menuVoteBlock(voteNumber), '');
      if (trimmed === menu) {
        throw new Error(`Vote ${voteNumber} is not on the recorded 119-2 menu`);
      }
      return trimmed;
    },
    fixtureMenuXml(119, 2),
  );
  return serveMenuXml(text, lastModified);
}

/** The 119-2 menu as it looked before vote 244: the recorded menu minus its newest block, published earlier. */
export function menuBefore244(lastModified: Date): () => Promise<Response> {
  return menuWithout([244], lastModified);
}

/** The whole recorded 119-2 menu, served with `lastModified` instead of its recorded one. */
export function menuServedAt(lastModified: Date): () => Promise<Response> {
  return menuWithout([], lastModified);
}

/** The recorded 119-2 menu with every vote removed (`<votes/>`), served with `lastModified`. */
export function emptyMenuServedAt(lastModified: Date): () => Promise<Response> {
  const text = fixtureMenuXml(119, 2).replace(/<votes>[\s\S]*<\/votes>/, '<votes/>');
  return serveMenuXml(text, lastModified);
}

/** The step, its database and its clock. */
export interface StepHarness {
  readonly database: TestDatabaseAccess;
  readonly clock: () => ManualClock;
  /**
   * Runs the step for 119-2 unless `options` say otherwise; `routes` override single URLs.
   * `operationalEvents` replaces the default logging hook (M1-12).
   */
  readonly run: (
    options?: Partial<SenateVotesStepOptions>,
    routes?: ReadonlyMap<string, () => Promise<Response>>,
    operationalEvents?: OperationalEventHook,
  ) => Promise<StepRun>;
  readonly sessionRuns: (scope?: string) => Promise<(typeof ingestRuns.$inferSelect)[]>;
  readonly storedVotes: () => Promise<(typeof votes.$inferSelect)[]>;
  readonly storedPositions: () => Promise<(typeof votePositions.$inferSelect)[]>;
  readonly tableRowCounts: () => Promise<Readonly<Record<string, number>>>;
}

/** Call at the top of a `describe`: registers the test-database hooks and a clock reset per test. */
export function useStepHarness(): StepHarness {
  const database = useTestDatabase();
  let clock = createManualClock(STEP_TEST_START);
  beforeEach(() => {
    clock = createManualClock(STEP_TEST_START);
  });

  return {
    database,
    clock: () => clock,
    run: async (options = {}, routes = new Map(), operationalEvents = undefined) => {
      const observed = observeRequests(conditionalFetch(routeFetch(routes, replayFixtures())));
      const capturing = createCapturingLogger();
      const outcome = await runSenateVotesStep(
        {
          db: database.db,
          http: createTestHttpClient(observed.fetch),
          logger: capturing.logger,
          clock,
          operationalEvents,
        },
        { congress: 119, session: 2, ...options },
      );
      const requests = observed.requests();
      return {
        outcome,
        menuRequests: requests.filter((request) => request.url.includes('/roll_call_lists/')),
        detailRequests: requests
          .filter((request) => request.url.includes('/roll_call_votes/'))
          .map((request) => request.url),
        logs: capturing.records(),
      };
    },
    sessionRuns: (scope = 'senate:votes:119-2') =>
      database.db
        .select()
        .from(ingestRuns)
        .where(eq(ingestRuns.scope, scope))
        .orderBy(asc(ingestRuns.startedAt)),
    storedVotes: () => database.db.select().from(votes).orderBy(asc(votes.sourceId)),
    storedPositions: () => database.db.select().from(votePositions).orderBy(asc(votePositions.id)),
    tableRowCounts: async () => {
      const entries = await Promise.all(
        listSchemaTableNames().map(async (table) => {
          const result = await database.db.execute<{ readonly n: number }>(
            sql`select count(*)::int as n from ${sql.identifier(table)}`,
          );
          const [row] = result.rows;
          return [table, row?.n ?? -1] as const;
        }),
      );
      return Object.fromEntries(entries);
    },
  };
}
