/**
 * Test support for the tester's M1-08 acceptance tests (never imported by production code): a
 * database populated through the REAL loaders from the recorded fixtures (Indiana's bulk archive,
 * Congress.gov / House Clerk / senate.gov / congress-legislators replays), a content digest that does
 * not depend on the QA code under test, and a write tripwire that fails any INSERT, UPDATE, DELETE or
 * TRUNCATE statement.
 */
import type { Database, DatabaseHandle } from '@just-us/db';
import { seedAll } from '@just-us/db';
import { listSchemaTableNames } from '@just-us/db/testing';
import { type Clock, createHttpClient, type FetchFunction, instantClock } from '@just-us/shared';
import { sql } from 'drizzle-orm';
import { createFederalDependencies } from '../../federal/create-federal-dependencies.js';
import type { FederalIngestOptions } from '../../federal/federal-options.js';
import { runFederalIngest } from '../../federal/run-federal-ingest.js';
import { senateVotesStep } from '../../federal/senate/senate-votes-federal-step.js';
import { conditionalFetch, replayFixtures } from '../../federal/senate/testing/test-http.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
} from '../../federal/testing/federal-database.js';
import {
  createReplayFetch,
  FIXED_NOW,
  TEST_API_KEY,
} from '../../federal/testing/federal-fixtures.js';
import { captureLogger, federalOptions } from '../../federal/testing/federal-harness.js';
import { runHarnessedIngest } from '../../indiana/test-support/ingest-harness.js';
import { BULK_TRIMMED_ARCHIVE_PATH } from '../../indiana/test-support/recorded-fixtures.js';

const SENATE_HOSTS: ReadonlySet<string> = new Set(['www.senate.gov', 'unitedstates.github.io']);

/** A clock that moves one second per reading from `startMs` (each run row gets its own started_at). */
export function tickingClock(startMs: number): Clock {
  let current = startMs;
  return {
    now: () => {
      current += 1_000;
      return current;
    },
    sleep: () => Promise.resolve(),
  };
}

/** Indiana 2026 from the real 2026 export trimmed to HB 1065, HB 1032 and SB 164, via the bulk path. */
export async function populateIndiana(db: Database, now = '2026-09-28T12:00:00.000Z') {
  return runHarnessedIngest(db, { now, flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH } });
}

/** What a federal votes run needs besides its database. */
export interface FederalVotesRunInput {
  readonly db: Database;
  readonly pool: DatabaseHandle['pool'];
  readonly at?: number;
  readonly clock?: Clock;
  readonly dryRun?: boolean;
  readonly only?: FederalIngestOptions['only'];
  readonly options?: Partial<FederalIngestOptions>;
}

/** One `ingest federal` over the recorded fixtures (members and votes by default, Senate wired). */
export async function runFederalOverFixtures(input: FederalVotesRunInput) {
  const federal = createReplayFetch();
  const senate = conditionalFetch(replayFixtures());
  const requests: string[] = [];
  const fetch: FetchFunction = (url, init) => {
    requests.push(url.href);
    return SENATE_HOSTS.has(url.hostname) ? senate(url, init) : federal.fetch(url, init);
  };
  const http = createHttpClient({ fetch, clock: instantClock(), random: () => 0 });
  const captured = captureLogger();
  const dependencies = createFederalDependencies({
    db: input.db,
    http,
    apiKey: TEST_API_KEY,
    clock: input.clock ?? tickingClock(input.at ?? FIXED_NOW),
    logger: captured.logger,
    dryRun: input.dryRun ?? false,
  });
  const report = await runFederalIngest(
    { dependencies, database: input.db, pool: input.pool, http, senateVotesStep },
    federalOptions({
      only: input.only ?? 'votes',
      dryRun: input.dryRun ?? false,
      ...input.options,
    }),
  );
  return { report, requests, logs: captured.lines };
}

/** The recorded delegation, then both 119th House sessions and both Senate sessions. */
async function populateFederal(db: Database, pool: DatabaseHandle['pool'], at = FIXED_NOW) {
  await loadRecordedMembers(db, DELEGATION_BIOGUIDE_IDS);
  return runFederalOverFixtures({ db, pool, at });
}

/** Reference data plus Indiana plus the federal delegation and votes: the world the QA tests read. */
export async function populateWorld(db: Database, pool: DatabaseHandle['pool']) {
  await seedAll(db);
  const indiana = await populateIndiana(db);
  const federal = await populateFederal(db, pool);
  return { indiana, federal };
}

/** One table's size and an order-independent md5 over every row's complete text form. */
export interface ContentDigest {
  readonly rows: number;
  readonly digest: string;
}

/**
 * md5 of every row's full content (all columns, timestamps included) per table. Unlike the QA digest
 * (primary keys and live flags), this notices a row whose content or `updated_at` changed, so equal
 * digests prove a re-run (or a dry run) touched nothing. Independent of the code under test.
 */
export async function contentDigests(
  db: Database,
): Promise<Readonly<Record<string, ContentDigest>>> {
  const entries: [string, ContentDigest][] = [];
  for (const table of listSchemaTableNames().toSorted()) {
    const result = await db.execute<{ readonly rows: number; readonly digest: string }>(
      sql`select count(*)::int as rows,
                 coalesce(md5(string_agg(md5(t::text), ',' order by md5(t::text))), md5('')) as digest
            from ${sql.identifier(table)} t`,
    );
    const [row] = result.rows;
    if (row === undefined) {
      throw new Error(`no digest row for ${table}`);
    }
    entries.push([table, { rows: row.rows, digest: row.digest }]);
  }
  return Object.fromEntries(entries);
}

const TRIPWIRE_FUNCTION = 'tester_forbid_every_write';

/**
 * Attaches a statement-level BEFORE INSERT/UPDATE/DELETE/TRUNCATE trigger to every table, runs `use`,
 * then removes them. Any write statement, matching a row or not, raises, so `use` completing proves
 * it issued none.
 */
export async function withWriteTripwire<T>(
  pool: DatabaseHandle['pool'],
  use: () => Promise<T>,
): Promise<T> {
  const tables = listSchemaTableNames();
  await pool.query(
    [
      `drop function if exists ${TRIPWIRE_FUNCTION}() cascade`,
      `create function ${TRIPWIRE_FUNCTION}() returns trigger language plpgsql as $$
         begin raise exception 'WRITE ATTEMPTED on % (%)', tg_table_name, tg_op; end $$`,
      ...tables.flatMap((table) => [
        `create trigger ${TRIPWIRE_FUNCTION} before insert or update or delete on "${table}"
           for each statement execute function ${TRIPWIRE_FUNCTION}()`,
        `create trigger ${TRIPWIRE_FUNCTION}_truncate before truncate on "${table}"
           for each statement execute function ${TRIPWIRE_FUNCTION}()`,
      ]),
    ].join(';\n'),
  );
  try {
    return await use();
  } finally {
    await pool.query(`drop function if exists ${TRIPWIRE_FUNCTION}() cascade`);
  }
}
