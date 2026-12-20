/**
 * Attack (6): a plan check that cannot fail proves nothing. This file carries its own plan walker and
 * first plants queries without an index (it must flag them), then walks the 12 statements the readers
 * send in keyed mode (it must not).
 */
import { seedAll } from '@just-us/db';
import {
  createRecordingDatabase,
  findDistrictId,
  findSessionId,
  insertTestBill,
  insertTestLegislator,
  insertTestSummary,
  insertTestTerm,
  insertTestVote,
  replaceTestBillActions,
  replaceTestBillVersions,
  replaceTestSponsorships,
  replaceTestVotePositions,
  useTestDatabase,
} from '@just-us/db/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PLANNING_TEST_TIMEOUT_MILLIS,
  prepareForPlanning,
  readIndexFacts,
} from '../../testing/query-plan-database.js';
import { type IndexFacts, isPredicateImpliedBy } from '../../testing/query-plan-walk.js';
import { readBillPages } from './read-bill-pages.js';
import { readLegislatorPages } from './read-legislator-pages.js';
import { readVotePages } from './read-vote-pages.js';

interface Node {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string;
  readonly 'Index Name'?: string;
  readonly 'Index Cond'?: string;
  readonly Plans?: readonly Node[];
}

/**
 * A scan of a partial index whose predicate the statement implies needs no Index Cond: the predicate
 * is the condition (M2-05 plan-test fix). Any other index walk without one is an offence.
 */
function offences(node: Node, indexes: ReadonlyMap<string, IndexFacts>, sql: string): string[] {
  const own: string[] = [];
  const type = node['Node Type'];
  if (type === 'Seq Scan') {
    own.push(`Seq Scan on ${node['Relation Name'] ?? '?'}`);
  }
  if (
    (type === 'Index Scan' || type === 'Index Only Scan' || type === 'Bitmap Index Scan') &&
    node['Index Cond'] === undefined
  ) {
    const predicate = indexes.get(node['Index Name'] ?? '')?.predicate ?? null;
    const scansImpliedPartialIndex =
      type !== 'Bitmap Index Scan' && predicate !== null && isPredicateImpliedBy(predicate, sql);
    if (!scansImpliedPartialIndex) {
      own.push(`${type} without Index Cond`);
    }
  }
  return [...own, ...(node.Plans ?? []).flatMap((child) => offences(child, indexes, sql))];
}

describe('index plans (planted)', () => {
  const testDatabase = useTestDatabase();

  async function plan(sql: string, params: readonly unknown[]): Promise<string[]> {
    const client = await testDatabase.pool.connect();
    try {
      await client.query('begin');
      await client.query('set local enable_seqscan = off');
      await client.query('set local enable_hashjoin = off');
      await client.query('set local enable_mergejoin = off');
      const result = await client.query(`explain (format json) ${sql}`, [...params]);
      await client.query('rollback');
      const row = result.rows[0] as { 'QUERY PLAN': readonly { Plan: Node }[] };
      return offences(
        row['QUERY PLAN'][0]?.Plan as Node,
        await readIndexFacts(testDatabase.pool),
        sql,
      );
    } finally {
      client.release();
    }
  }

  beforeEach(async () => {
    await seedAll(testDatabase.db);
  });

  it('flags a query on an unindexed column (votes.session_id) and on a bare table', async () => {
    expect(
      await plan('select * from votes where session_id = $1', [
        '00000000-0000-0000-0000-000000000000',
      ]),
    ).toContain('Seq Scan on votes');
    expect(await plan('select * from sponsorships where sponsor_name = $1', ['x'])).toContain(
      'Seq Scan on sponsorships',
    );
    expect(await plan('select * from bill_actions', [])).toContain('Seq Scan on bill_actions');
  });

  it('flags a full walk of a partial index the statement does not imply, passes one it does', async () => {
    const partialScan = async (sql: string): Promise<string[]> => {
      const client = await testDatabase.pool.connect();
      try {
        await client.query('begin');
        await client.query('set local enable_seqscan = off');
        await client.query('set local enable_bitmapscan = off');
        const result = await client.query(`explain (format json) ${sql}`);
        await client.query('rollback');
        const row = result.rows[0] as { 'QUERY PLAN': readonly { Plan: Node }[] };
        return offences(
          row['QUERY PLAN'][0]?.Plan as Node,
          await readIndexFacts(testDatabase.pool),
          sql,
        );
      } finally {
        client.release();
      }
    };
    // terms_current_idx is (district_id) where end_on is null: implied, so a bare scan is the condition.
    expect(await partialScan('select id from "terms" where "terms"."end_on" is null')).toEqual([]);
    // Ordering by votes_date_idx (not partial) without a filter walks the whole index.
    expect(
      await partialScan('select id from "votes" order by "votes"."voted_on" desc limit 1'),
    ).toContain('Index Scan without Index Cond');
  });

  it('passes an indexed lookup (the control: the walker is not flagging everything)', async () => {
    expect(await plan('select * from legislators where slug = $1', ['x'])).toEqual([]);
  });

  it('plans none of the 12 statements the readers send with a Seq Scan or an unconditioned index walk', {
    timeout: PLANNING_TEST_TIMEOUT_MILLIS,
  }, async () => {
    const db = testDatabase.db;
    const federal = await findSessionId(db, 'federal', '119');
    const member = await insertTestLegislator(db, {
      slug: 'plan-member',
      displayName: 'P',
      level: 'state',
      source: 'openstates',
    });
    await insertTestTerm(db, {
      legislatorId: member,
      districtId: await findDistrictId(db, 'IN-HD-97'),
      chamber: 'house',
      startOn: '2024-01-01',
    });
    const billId = await insertTestBill(db, {
      sessionId: federal,
      level: 'federal',
      chamber: 'house',
      billType: 'hr',
      number: 1,
      identifier: 'H.R. 1',
      slug: 'hr-1-119',
      title: 't',
      raw: {
        sponsors: [{ bioguideId: 'X1', firstName: 'F', lastName: 'L', party: 'R', state: 'IN' }],
      },
    });
    await replaceTestSponsorships(db, billId, [
      { sourceKey: 's', legislatorId: member, sponsorName: 'P', role: 'sponsor', isPrimary: true },
    ]);
    await replaceTestBillActions(db, billId, [
      { sourceKey: 'a', sequence: 1, actedOn: '2025-01-01', description: 'd' },
    ]);
    const versions = await replaceTestBillVersions(db, billId, [
      { sourceKey: 'v', sequence: 1, name: 'v' },
    ]);
    const versionId = versions.get('v');
    if (versionId === undefined) {
      throw new Error('no version');
    }
    await insertTestSummary(db, {
      billVersionId: versionId,
      generator: 'crs',
      headline: 'h',
      bodyMarkdown: 'b',
      structured: { actionDate: '2025-01-01' },
    });
    const voteId = await insertTestVote(db, {
      sessionId: federal,
      level: 'federal',
      chamber: 'house',
      source: 'congress_gov',
      sourceId: '119-1-1',
      congressSession: 1,
      rollCallNumber: 1,
      votedOn: '2025-01-02',
      question: 'q',
      result: 'r',
      billId,
    });
    await replaceTestVotePositions(db, voteId, [
      { voterKey: 'k', voterName: 'P', legislatorId: member, option: 'yes' },
    ]);

    // Production proportions, then fresh statistics: the plan must depend neither on the scenario's
    // tiny row counts nor on when autovacuum last ran.
    await prepareForPlanning(testDatabase.pool);
    const recording = createRecordingDatabase(testDatabase.pool);
    await readLegislatorPages(
      recording.db,
      { sponsorshipsPerRole: 10, recentVotes: 20 },
      { kind: 'keys', keys: ['plan-member'] },
    );
    await readBillPages(recording.db, { kind: 'keys', keys: ['hr-1-119'] });
    await readVotePages(recording.db, {
      kind: 'keys',
      keys: [{ source: 'congress_gov', sourceId: '119-1-1' }],
    });
    const selects = recording
      .recordedStatements()
      .filter((statement) => /^select /i.test(statement.sql));
    expect(selects).toHaveLength(12);
    const failures: string[] = [];
    for (const statement of selects) {
      for (const problem of await plan(statement.sql, statement.params)) {
        failures.push(`${statement.sql.slice(0, 70)}: ${problem}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
