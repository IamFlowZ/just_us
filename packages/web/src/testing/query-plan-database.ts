/**
 * The database side of the query-plan tests: index facts from pg_index, and fresh planner statistics
 * so the plans do not depend on when autovacuum last analysed the test tables.
 */
import type pg from 'pg';
import { z } from 'zod';
import type { IndexFacts } from './query-plan-walk.js';

const indexFactsRowSchema = z.object({
  index_name: z.string(),
  leading_column: z.string(),
  predicate: z.string().nullable(),
});

/** Index name → leading column and partial-index predicate, for every index in the public schema. */
export async function readIndexFacts(pool: pg.Pool): Promise<ReadonlyMap<string, IndexFacts>> {
  const result = await pool.query(`
    select index_class.relname as index_name,
           attribute.attname as leading_column,
           pg_get_expr(index_entry.indpred, index_entry.indrelid) as predicate
    from pg_index index_entry
    join pg_class index_class on index_class.oid = index_entry.indexrelid
    join pg_namespace namespace on namespace.oid = index_class.relnamespace
    join pg_attribute attribute
      on attribute.attrelid = index_entry.indrelid and attribute.attnum = index_entry.indkey[0]
    where namespace.nspname = 'public'`);
  return new Map(
    result.rows.map((row) => {
      const parsed = indexFactsRowSchema.parse(row);
      return [
        parsed.index_name,
        { leadingColumn: parsed.leading_column, predicate: parsed.predicate },
      ];
    }),
  );
}

/**
 * Synthetic filler rows (no real people or bills), enough that a one-key lookup is selective: 100
 * legislators with terms, 500 federal bills each with 2 sponsorships, 2 actions and a version with a
 * current CRS row, and 300 votes with 10 positions each (about 3,700 rows; kept small because the
 * plan tests insert them before every test). With only a scenario's handful of rows, fresh
 * statistics make a full walk of a tiny index cheaper than the keyed lookup and the planner drives
 * from the wrong side; with these, a one-key lookup is as selective as it is in production. Keyed
 * readers never return filler rows (their keys are `filler`-prefixed). Call after seedAll.
 */
export async function insertPlanningFiller(pool: pg.Pool): Promise<void> {
  await pool.query(FILLER_SQL);
}

const FILLER_SQL = `
insert into legislators (level, source, source_id, slug, display_name, is_active)
select 'state', 'manual', 'filler:' || g, 'filler-' || g, 'Filler ' || g, true
from generate_series(1, 100) g;

insert into terms (legislator_id, district_id, chamber, start_on, source_ref)
select l.id, d.id, d.chamber, date '2024-01-01', 'filler'
from (select id, row_number() over (order by slug) as n from legislators where source_id like 'filler:%') l
join (select id, chamber, row_number() over (order by code, cycle) as n from districts) d
  on d.n = ((l.n - 1) % (select count(*) from districts)) + 1;

insert into bills (level, source, source_id, session_id, chamber, bill_type, number, identifier, slug, title, detail_fetched_at)
select 'federal', 'manual', 'filler:' || g,
       (select id from legislative_sessions where level = 'federal' and identifier = '119'),
       'house', 'hr', 100000 + g, 'H.R. ' || (100000 + g), 'hr-' || (100000 + g) || '-filler', 'Filler', now()
from generate_series(1, 500) g;

create temporary table filler_bills on commit drop as
  select id, row_number() over (order by slug) as n from bills where source_id like 'filler:%';
create temporary table filler_legislators on commit drop as
  select id, row_number() over (order by slug) as n from legislators where source_id like 'filler:%';

insert into sponsorships (bill_id, legislator_id, sponsor_name, role, is_primary, source_key, sponsored_on)
select b.id, l.id, 'Filler', case when k = 0 then 'sponsor' else 'cosponsor' end, k = 0, 'filler:' || k,
       date '2025-01-01' + (b.n % 300)::int
from filler_bills b cross join generate_series(0, 1) k
join filler_legislators l on l.n = ((b.n * 2 + k) % 100) + 1;

insert into bill_actions (bill_id, sequence, acted_on, description, source_key)
select b.id, k, date '2025-01-01', 'Filler', 'filler:' || k from filler_bills b, generate_series(1, 2) k;

insert into bill_versions (bill_id, sequence, source_key, name)
select b.id, k, 'filler-' || k, 'Filler' from filler_bills b, generate_series(1, 1) k;

insert into summaries (bill_version_id, generator, headline, body_markdown, structured, input_sha256, is_current, review_status)
select v.id, 'crs', 'Filler', 'Filler', '{"actionDate": "2025-01-01"}'::jsonb, 'filler:' || v.id, true, 'auto_approved'
from bill_versions v join filler_bills b on b.id = v.bill_id;

insert into votes (level, chamber, source, source_id, session_id, bill_id, roll_call_number, congress_session, voted_on, question, result)
select 'federal', 'house', 'manual', 'filler-' || b.n,
       (select id from legislative_sessions where level = 'federal' and identifier = '119'),
       b.id, 100000 + b.n, 1, date '2025-01-01' + (b.n % 300)::int, 'Filler', 'Passed'
from filler_bills b where b.n <= 300;

insert into vote_positions (vote_id, legislator_id, voter_key, voter_name, option, raw_option)
select v.id, l.id, 'filler:' || k, 'Filler', 'yes', 'yes'
from (select id, row_number() over (order by source_id) as n from votes where source_id like 'filler-%') v
cross join generate_series(1, 10) k
join filler_legislators l on l.n = ((v.n * 10 + k) % 100) + 1;
`;

/** The tables the read models query (design §5). */
const READ_MODEL_TABLES = [
  'legislators',
  'terms',
  'districts',
  'legislative_sessions',
  'bills',
  'bill_actions',
  'bill_versions',
  'summaries',
  'sponsorships',
  'votes',
  'vote_positions',
] as const;

/** `analyze` of the read-model tables: planner statistics match the rows the test just inserted. */
export async function analyzeTestDatabase(pool: pg.Pool): Promise<void> {
  await pool.query(`analyze ${READ_MODEL_TABLES.join(', ')}`);
}

/** Time a test that inserts the filler may take on a loaded machine (the default is 60 s). */
export const PLANNING_TEST_TIMEOUT_MILLIS = 180_000;

/** Filler rows, then fresh statistics: what every plan check runs right before it EXPLAINs. */
export async function prepareForPlanning(pool: pg.Pool): Promise<void> {
  await insertPlanningFiller(pool);
  await analyzeTestDatabase(pool);
}
