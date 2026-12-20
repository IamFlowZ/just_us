/**
 * "Every query has an index to use" (design §10.2). The test database holds a handful of rows, so a
 * row-count threshold would prove nothing; instead each statement the readers send is EXPLAINed with
 * sequential scans, hash joins and merge joins disabled. Postgres then still picks a Seq Scan only
 * when no index can serve the access, and an index walk without an Index Cond means no index matched
 * the predicate. The statements are recorded from the readers in keyed mode with one key, which is the
 * exact SQL text the build sends for child queries (one text in both modes, `= any($ids::uuid[])`).
 *
 * Each Index Cond must constrain its index's leading column (else the index is walked whole), and each
 * statement must use the indexes the design names for it.
 *
 * The only exemption: the 'all'-mode root queries (L1, B1, V1 without their key filter) read every
 * row once per build by definition. They are not EXPLAINed here; their keyed form is.
 */
import { seedAll } from '@just-us/db';
import {
  createRecordingDatabase,
  type RecordedStatement,
  useTestDatabase,
} from '@just-us/db/testing';
import type pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  collectIndexNames,
  explainResultSchema,
  findUnindexedAccess,
  type PlanNode,
} from '../../testing/query-plan-walk.js';
import {
  insertReadModelScenario,
  SCENARIO_BILL_SLUGS,
  SCENARIO_LEGISLATOR_SLUGS,
  SCENARIO_VOTE_KEYS,
} from '../../testing/read-model-scenario.js';
import { LEGISLATOR_PAGE_LIMITS } from './legislator-page-limits.js';
import { readBillPages } from './read-bill-pages.js';
import { readLegislatorPages } from './read-legislator-pages.js';
import { readVotePages } from './read-vote-pages.js';

/** The statements per reader, in the order they are sent (design §5). */
const STATEMENT_NAMES = {
  legislator: ['L1', 'L2', 'L3', 'L4'],
  bill: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'],
  vote: ['V1', 'V2'],
} as const;

/**
 * The indexes each statement must use (design §5 "Index used (keyed)"); a plan may use more. An
 * array entry means any one of those indexes: every one is led by the same column, so each serves
 * the access with a real Index Cond and the planner picks among them by cost.
 */
const EXPECTED_INDEXES: Readonly<Record<string, readonly (string | readonly string[])[]>> = {
  L1: ['legislators_slug_unique'],
  L2: ['terms_legislator_id_district_id_start_on_unique', 'districts_pkey'],
  L3: ['sponsorships_legislator_idx', 'bills_pkey', 'legislative_sessions_pkey'],
  L4: ['vote_positions_legislator_idx', 'votes_pkey', 'bills_pkey', 'legislative_sessions_pkey'],
  B1: ['bills_slug_unique', 'legislative_sessions_pkey', 'legislators_source_source_id_unique'],
  B2: ['bill_actions_bill_id_source_key_unique'],
  B3: ['bill_versions_bill_id_source_key_unique'],
  B4: [
    'bill_versions_bill_id_source_key_unique',
    ['summaries_current_bv_idx', 'summaries_cache_idx', 'summaries_official_idx'],
  ],
  B5: ['sponsorships_bill_id_source_key_unique', 'legislators_pkey'],
  B6: ['votes_bill_idx', 'legislative_sessions_pkey'],
  V1: ['votes_source_source_id_unique', 'legislative_sessions_pkey', 'bills_pkey'],
  V2: [
    'vote_positions_vote_id_voter_key_unique',
    'votes_pkey',
    'legislators_pkey',
    'terms_legislator_id_district_id_start_on_unique',
    'districts_pkey',
  ],
};

const leadingColumnRowSchema = z.object({ index_name: z.string(), leading_column: z.string() });

/** Index name → its first column, for every index in the public schema. */
async function readLeadingColumns(pool: pg.Pool): Promise<ReadonlyMap<string, string>> {
  const result = await pool.query(`
    select index_class.relname as index_name, attribute.attname as leading_column
    from pg_index index_entry
    join pg_class index_class on index_class.oid = index_entry.indexrelid
    join pg_namespace namespace on namespace.oid = index_class.relnamespace
    join pg_attribute attribute
      on attribute.attrelid = index_entry.indrelid and attribute.attnum = index_entry.indkey[0]
    where namespace.nspname = 'public'`);
  return new Map(
    result.rows.map((row) => {
      const parsed = leadingColumnRowSchema.parse(row);
      return [parsed.index_name, parsed.leading_column];
    }),
  );
}

describe('every read-model query has an index to use', () => {
  const testDatabase = useTestDatabase();
  let statements: ReadonlyArray<{ readonly name: string; readonly statement: RecordedStatement }> =
    [];

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
    const recording = createRecordingDatabase(testDatabase.pool);
    await readLegislatorPages(recording.db, LEGISLATOR_PAGE_LIMITS, {
      kind: 'keys',
      keys: [SCENARIO_LEGISLATOR_SLUGS.stateRepresentative],
    });
    const legislatorStatements = recording.recordedStatements();
    recording.clear();
    await readBillPages(recording.db, {
      kind: 'keys',
      keys: [SCENARIO_BILL_SLUGS.federalHouseBill],
    });
    const billStatements = recording.recordedStatements();
    recording.clear();
    await readVotePages(recording.db, {
      kind: 'keys',
      keys: [SCENARIO_VOTE_KEYS.indianaSenateVote],
    });
    const voteStatements = recording.recordedStatements();
    const name = (names: readonly string[], recorded: readonly RecordedStatement[]) => {
      expect(recorded).toHaveLength(names.length);
      return recorded.map((statement, index) => ({ name: names[index] ?? '?', statement }));
    };
    statements = [
      ...name(STATEMENT_NAMES.legislator, legislatorStatements),
      ...name(STATEMENT_NAMES.bill, billStatements),
      ...name(STATEMENT_NAMES.vote, voteStatements),
    ];
  });

  it('records the 12 statements the build sends', () => {
    expect(statements.map((entry) => entry.name)).toEqual([
      ...STATEMENT_NAMES.legislator,
      ...STATEMENT_NAMES.bill,
      ...STATEMENT_NAMES.vote,
    ]);
  });

  /** EXPLAINs one recorded statement with seq scans, hash and merge joins off; returns its plan. */
  async function explainForcingIndexes(statement: RecordedStatement): Promise<PlanNode> {
    const client = await testDatabase.pool.connect();
    try {
      await client.query('begin');
      try {
        await client.query('set local enable_seqscan = off');
        await client.query('set local enable_hashjoin = off');
        await client.query('set local enable_mergejoin = off');
        const result = await client.query({
          text: `explain (format json) ${statement.sql}`,
          values: [...statement.params],
        });
        const [explained] = explainResultSchema.parse(result.rows[0]?.['QUERY PLAN']);
        if (explained === undefined) {
          throw new Error('EXPLAIN returned no plan');
        }
        return explained.Plan;
      } finally {
        await client.query('rollback');
      }
    } finally {
      client.release();
    }
  }

  it('flags the all-mode V1, which reads every vote (the control: the walk can fail)', async () => {
    const recording = createRecordingDatabase(testDatabase.pool);
    await readVotePages(recording.db);
    const [allModeRoot] = recording.recordedStatements();
    if (allModeRoot === undefined) {
      throw new Error('readVotePages sent no statement');
    }
    const leadingColumns = await readLeadingColumns(testDatabase.pool);
    expect(
      findUnindexedAccess(await explainForcingIndexes(allModeRoot), leadingColumns),
    ).not.toEqual([]);
  });

  it('plans every statement on its design indexes, each constrained on its leading column', async () => {
    const leadingColumns = await readLeadingColumns(testDatabase.pool);
    const failures: string[] = [];
    for (const { name, statement } of statements) {
      const plan = await explainForcingIndexes(statement);
      failures.push(
        ...findUnindexedAccess(plan, leadingColumns).map((problem) => `${name}: ${problem}`),
      );
      const used = collectIndexNames(plan);
      for (const expected of EXPECTED_INDEXES[name] ?? []) {
        const acceptable = typeof expected === 'string' ? [expected] : expected;
        if (!acceptable.some((indexName) => used.includes(indexName))) {
          failures.push(
            `${name}: does not use ${acceptable.join(' or ')} (uses ${used.join(', ')})`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
