/**
 * "Every query has an index to use" (design §10.2). The test database holds a handful of rows, so a
 * row-count threshold would prove nothing; instead each statement the readers send is EXPLAINed with
 * sequential scans, hash joins and merge joins disabled. Postgres then still picks a Seq Scan only
 * when no index can serve the access, and an index walk without an Index Cond means no index matched
 * the predicate. The statements are recorded from the readers in keyed mode with one key, which is the
 * exact SQL text the build sends for child queries (one text in both modes, `= any($ids::uuid[])`).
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
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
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

/** The root queries whose 'all' form is exempt (documented above); their keyed form is checked. */
export const ALL_MODE_EXEMPT_QUERIES = ['L1', 'B1', 'V1'] as const;

/** The statements per reader, in the order they are sent (design §5). */
const STATEMENT_NAMES = {
  legislator: ['L1', 'L2', 'L3', 'L4'],
  bill: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'],
  vote: ['V1', 'V2'],
} as const;

/** One node of `explain (format json)` output; only the fields the walk reads. */
interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string | undefined;
  readonly 'Index Name'?: string | undefined;
  readonly 'Index Cond'?: string | undefined;
  readonly Plans?: readonly PlanNode[] | undefined;
}

const planNodeSchema: z.ZodType<PlanNode> = z.lazy(() =>
  z
    .object({
      'Node Type': z.string(),
      'Relation Name': z.string().optional(),
      'Index Name': z.string().optional(),
      'Index Cond': z.string().optional(),
      Plans: z.array(planNodeSchema).optional(),
    })
    .loose(),
);
const explainResultSchema = z.array(z.object({ Plan: planNodeSchema }));

/** Every node that shows a query without an index to use, described for the failure message. */
export function findUnindexedAccess(node: PlanNode): readonly string[] {
  const here: string[] = [];
  const nodeType = node['Node Type'];
  const relation = node['Relation Name'] ?? '?';
  if (nodeType === 'Seq Scan') {
    here.push(`Seq Scan on ${relation}`);
  }
  if (
    (nodeType === 'Index Scan' || nodeType === 'Index Only Scan') &&
    node['Index Cond'] === undefined
  ) {
    here.push(
      `${nodeType} on ${relation} using ${node['Index Name'] ?? '?'} without an Index Cond`,
    );
  }
  if (nodeType === 'Bitmap Heap Scan') {
    for (const child of node.Plans ?? []) {
      if (child['Node Type'] === 'Bitmap Index Scan' && child['Index Cond'] === undefined) {
        here.push(
          `Bitmap Index Scan using ${child['Index Name'] ?? '?'} on ${relation} without an Index Cond`,
        );
      }
    }
  }
  return [...here, ...(node.Plans ?? []).flatMap(findUnindexedAccess)];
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

  /** EXPLAINs one recorded statement with seq scans, hash and merge joins off; returns the problems. */
  async function explainForcingIndexes(statement: RecordedStatement): Promise<readonly string[]> {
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
        return findUnindexedAccess(explained.Plan);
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
    expect(await explainForcingIndexes(allModeRoot)).not.toEqual([]);
  });

  it('plans every statement without a Seq Scan or an unconditioned index walk', async () => {
    const failures: string[] = [];
    for (const { name, statement } of statements) {
      failures.push(
        ...(await explainForcingIndexes(statement)).map((problem) => `${name}: ${problem}`),
      );
    }
    expect(failures).toEqual([]);
  });
});

describe('findUnindexedAccess', () => {
  it('flags Seq Scans, conditionless index walks and conditionless bitmap scans, recursively', () => {
    expect(
      findUnindexedAccess({
        'Node Type': 'Nested Loop',
        Plans: [
          { 'Node Type': 'Seq Scan', 'Relation Name': 'votes' },
          { 'Node Type': 'Index Scan', 'Relation Name': 'bills', 'Index Name': 'bills_pkey' },
          {
            'Node Type': 'Bitmap Heap Scan',
            'Relation Name': 'terms',
            Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': 'terms_unique' }],
          },
          {
            'Node Type': 'Index Only Scan',
            'Relation Name': 'legislators',
            'Index Name': 'legislators_slug_unique',
            'Index Cond': '(slug = ANY ($1))',
          },
        ],
      }),
    ).toEqual([
      'Seq Scan on votes',
      'Index Scan on bills using bills_pkey without an Index Cond',
      'Bitmap Index Scan using terms_unique on terms without an Index Cond',
    ]);
  });
});
