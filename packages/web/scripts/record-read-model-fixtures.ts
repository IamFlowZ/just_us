/**
 * `just web-record-read-model-fixtures`: records the read models' query rows and stored jsonb values
 * from the DEV database as the read-only web role (design §10.3). Refuses any database not named
 * `justus`. Writes pretty JSON with sorted keys under src/server/read-models/fixtures/. Trimming only
 * ever drops whole rows, never text. Every named key must exist; a missing one stops the recorder,
 * and the replacement is picked with one SQL query and recorded on the card (M2-06 §8.3 rule).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type DatabaseExecutor, parseDatabaseConnectionString } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createBuildDatabase } from '../src/server/build-database.js';
import { LEGISLATOR_PAGE_LIMITS } from '../src/server/read-models/legislator-page-limits.js';
import { queryBillPageRows } from '../src/server/read-models/query-bill-page-rows.js';
import { queryLegislatorPageRows } from '../src/server/read-models/query-legislator-page-rows.js';
import { queryVotePageRows } from '../src/server/read-models/query-vote-page-rows.js';
import type { VoteSourceKey } from '../src/server/read-models/route-keys.js';
import { loadWebEnvironment } from '../src/server/web-environment.js';
import { runWebScript } from './run-web-script.js';

/** The only database fixtures may come from. */
const DEV_DATABASE_NAME = 'justus';
const FIXTURES_DIRECTORY = fileURLToPath(
  new URL('../src/server/read-models/fixtures/', import.meta.url),
);

/**
 * M2-06's five cases: 931 sponsorships, statewide senator, all four Indiana roles, no votes, no terms
 * with votes. The no-votes case is allissa-impink since M2-15 (tyler-johnson's Senate votes were
 * restored by M2-14, as in the legislator page fixtures).
 */
export const LEGISLATOR_FIXTURE_SLUGS = [
  'andre-carson',
  'todd-young',
  'mark-genda',
  'allissa-impink',
  'andy-zay',
] as const;

/** Bills covering every case of design §10.3. */
export const BILL_FIXTURE_SLUGS = [
  'hr-1-119',
  'hr-6500-119',
  'hb-1001-2026',
  'sb-40-2026',
  's-68-119',
  'hr-9535-119',
  's-2398-119',
  'hr-10401-119',
] as const;

/** Votes: tie-break; 107 documents; Speaker 'other' with zero counts; Zay without a seat and the Johnson case. */
export const VOTE_FIXTURE_KEYS: readonly VoteSourceKey[] = [
  { source: 'senate_gov', sourceId: '119-2-00009' },
  { source: 'senate_gov', sourceId: '119-1-00546' },
  { source: 'congress_gov', sourceId: '119-1-2' },
  { source: 'openstates', sourceId: 'in:2026:senate:rc:12' },
];

/** The header every fixture file carries. */
interface FixtureHeader {
  readonly recordedAt: string;
  readonly database: typeof DEV_DATABASE_NAME;
  readonly trimmed: null | Readonly<Record<string, string>>;
}

/** Sorts object keys recursively so re-recording unchanged data gives an identical file. */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, sortKeysDeep(child)]),
    );
  }
  return value;
}

async function writeFixture(
  relativePath: string,
  header: FixtureHeader,
  body: object,
): Promise<void> {
  const path = join(FIXTURES_DIRECTORY, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(sortKeysDeep({ header, ...body }), null, 2)}\n`, 'utf8');
  console.error(`wrote ${relativePath}`);
}

function assertAllFound(kind: string, wanted: readonly string[], found: readonly string[]): void {
  const missing = wanted.filter((key) => !found.includes(key));
  if (missing.length > 0) {
    throw new Error(
      `${kind} not found in ${DEV_DATABASE_NAME}: ${missing.join(', ')}. Pick a replacement with the same case and record it on the card.`,
    );
  }
}

const storedValueRowSchema = z.object({ key: z.string(), value: z.unknown() });

/** Runs a `select <key>, <value>` query and returns `{ key: value }` in row order. */
async function selectStoredValues(
  database: DatabaseExecutor,
  query: ReturnType<typeof sql>,
): Promise<Readonly<Record<string, unknown>>> {
  const result = await database.execute(query);
  return Object.fromEntries(
    result.rows.map((row) => {
      const parsed = storedValueRowSchema.parse(row);
      return [parsed.key, parsed.value];
    }),
  );
}

async function recordStoredJson(database: DatabaseExecutor, header: FixtureHeader): Promise<void> {
  // Named bills, plus the first (by slug) federal sponsor with party I and with a middle name other
  // than H.R. 1's, and one sponsored by one of our members (the scenario's bioguide join).
  const sponsors = await selectStoredValues(
    database,
    sql`with picked as (
          select slug, 'named' as why from bills where slug in ('hr-1-119', 'hr-845-119', 's-68-119')
          union all (select slug, 'party-i' from bills where level = 'federal'
                       and raw->'sponsors'->0->>'party' = 'I' order by slug limit 1)
          union all (select slug, 'middle-name' from bills where level = 'federal' and slug <> 'hr-1-119'
                       and raw->'sponsors'->0 ? 'middleName' order by slug limit 1)
          union all (select b.slug, 'indiana-member' from bills b join legislators l
                       on l.source = 'congress_gov' and l.source_id = b.raw->'sponsors'->0->>'bioguideId'
                       where b.level = 'federal' order by b.slug limit 1))
        select p.slug as key,
               jsonb_build_object('why', p.why, 'sponsor', b.raw->'sponsors'->0,
                                  'cosponsors', b.raw->'cosponsors') as value
        from picked p join bills b on b.slug = p.slug order by p.slug`,
  );
  assertAllFound('bill sponsors', ['hr-1-119', 'hr-845-119', 's-68-119'], Object.keys(sponsors));
  await writeFixture('stored-json/bill-raw-sponsors.json', header, { sponsors });

  const tieBreakers = await selectStoredValues(
    database,
    sql`select source_id as key, raw->'roll_call_vote'->'tie_breaker' as value from votes
        where source = 'senate_gov' and source_id in ('119-2-00009', '119-2-00244') order by source_id`,
  );
  assertAllFound('tie-breakers', ['119-2-00009', '119-2-00244'], Object.keys(tieBreakers));
  await writeFixture('stored-json/senate-tie-breakers.json', header, { tieBreakers });

  const structured = await selectStoredValues(
    database,
    sql`(select 'crs' as key, s.structured as value from summaries s join bill_versions v on v.id = s.bill_version_id
           join bills b on b.id = v.bill_id where s.generator = 'crs' and b.slug = 'hr-1-119' and s.is_current
           order by v.sequence limit 1)
        union all
        (select 'lsa', s.structured from summaries s join bill_versions v on v.id = s.bill_version_id
           join bills b on b.id = v.bill_id where s.generator = 'lsa' and b.slug = 'hb-1001-2026' and s.is_current
           limit 1)`,
  );
  assertAllFound('summary structured', ['crs', 'lsa'], Object.keys(structured));
  await writeFixture('stored-json/summary-structured.json', header, { structured });

  const links = await selectStoredValues(
    database,
    sql`(select 'hconres-107-119 ih' as key, v.links as value from bill_versions v join bills b on b.id = v.bill_id
           where b.slug = 'hconres-107-119' and v.source_key = 'ih')
        union all
        (select 'hb-1001-2026 ' || v.source_key, v.links from bill_versions v join bills b on b.id = v.bill_id
           where b.slug = 'hb-1001-2026' order by v.sequence limit 1)
        union all
        (select 's-2398-119 ' || v.source_key, v.links from bill_versions v join bills b on b.id = v.bill_id
           where b.slug = 's-2398-119' and v.links = '[]'::jsonb limit 1)`,
  );
  if (Object.keys(links).length !== 3) {
    throw new Error(
      `bill version links: expected 3 recorded values, got ${Object.keys(links).length}`,
    );
  }
  await writeFixture('stored-json/bill-version-links.json', header, { links });

  const documents = await selectStoredValues(
    database,
    sql`(select source || ' ' || source_id as key, documents as value from votes
           where source = 'senate_gov' and source_id = '119-1-00546')
        union all
        (select source || ' ' || source_id, documents from votes
           where jsonb_array_length(documents) = 2 and documents @> '[{"type": "HAMDT"}]'::jsonb
           order by source, source_id limit 1)`,
  );
  if (Object.keys(documents).length !== 2) {
    throw new Error(
      `vote documents: expected 2 recorded values, got ${Object.keys(documents).length}`,
    );
  }
  await writeFixture('stored-json/vote-documents.json', header, { documents });
}

runWebScript(async () => {
  const environment = loadWebEnvironment();
  const { databaseName } = parseDatabaseConnectionString(environment.WEB_DATABASE_URL.reveal());
  if (databaseName !== DEV_DATABASE_NAME) {
    throw new Error(
      `Fixtures are recorded from the dev database "${DEV_DATABASE_NAME}" only; WEB_DATABASE_URL names "${databaseName}".`,
    );
  }
  const database = await createBuildDatabase(environment);
  const header: FixtureHeader = {
    recordedAt: new Date().toISOString(),
    database: DEV_DATABASE_NAME,
    trimmed: null,
  };

  const legislatorRows = await queryLegislatorPageRows(database, LEGISLATOR_PAGE_LIMITS, {
    kind: 'keys',
    keys: LEGISLATOR_FIXTURE_SLUGS,
  });
  assertAllFound(
    'legislators',
    LEGISLATOR_FIXTURE_SLUGS,
    legislatorRows.legislators.map((row) => row.slug),
  );
  await writeFixture('rows/legislator-page-rows.json', header, { rows: legislatorRows });

  const billRows = await queryBillPageRows(database, { kind: 'keys', keys: BILL_FIXTURE_SLUGS });
  assertAllFound(
    'bills',
    BILL_FIXTURE_SLUGS,
    billRows.bills.map((row) => row.slug),
  );
  await writeFixture('rows/bill-page-rows.json', header, { rows: billRows });

  const voteRows = await queryVotePageRows(database, { kind: 'keys', keys: VOTE_FIXTURE_KEYS });
  assertAllFound(
    'votes',
    VOTE_FIXTURE_KEYS.map((key) => `${key.source} ${key.sourceId}`),
    voteRows.votes.map((row) => `${row.source} ${row.sourceId}`),
  );
  await writeFixture('rows/vote-page-rows.json', header, { rows: voteRows });

  await recordStoredJson(database, header);
});
