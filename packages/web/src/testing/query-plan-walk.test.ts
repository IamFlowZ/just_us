import { describe, expect, it } from 'vitest';
import { collectIndexNames, findUnindexedAccess, type PlanNode } from './query-plan-walk.js';

const LEADING = new Map([
  ['bills_pkey', 'id'],
  ['terms_unique', 'legislator_id'],
  ['legislators_slug_unique', 'slug'],
  ['bill_actions_bill_id_source_key_unique', 'bill_id'],
]);

describe('findUnindexedAccess', () => {
  it('flags Seq Scans, conditionless index walks and conditionless bitmap scans, recursively', () => {
    const plan: PlanNode = {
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
          'Index Cond': '(slug = ANY ($1::text[]))',
        },
      ],
    };
    expect(findUnindexedAccess(plan, LEADING)).toEqual([
      'Seq Scan on votes',
      'Index Scan using bills_pkey on bills without an Index Cond',
      'Bitmap Index Scan using terms_unique on terms without an Index Cond',
    ]);
  });

  it('flags an Index Cond on a later column only (a full walk of the index)', () => {
    const plan: PlanNode = {
      'Node Type': 'Index Scan',
      'Relation Name': 'bill_actions',
      'Index Name': 'bill_actions_bill_id_source_key_unique',
      'Index Cond': "(source_key = 'a1'::text)",
    };
    expect(findUnindexedAccess(plan, LEADING)).toEqual([
      "Index Scan using bill_actions_bill_id_source_key_unique on bill_actions: Index Cond (source_key = 'a1'::text) does not constrain the leading column bill_id",
    ]);
  });

  it('does not take a column that merely contains the leading name (vote_id for id)', () => {
    const plan: PlanNode = {
      'Node Type': 'Index Scan',
      'Relation Name': 'bills',
      'Index Name': 'bills_pkey',
      'Index Cond': '(vote_id = $1)',
    };
    expect(findUnindexedAccess(plan, LEADING)).toHaveLength(1);
    expect(findUnindexedAccess({ ...plan, 'Index Cond': '(id = v.bill_id)' }, LEADING)).toEqual([]);
  });

  it('flags an index it does not know', () => {
    expect(
      findUnindexedAccess(
        { 'Node Type': 'Index Scan', 'Index Name': 'mystery_idx', 'Index Cond': '(x = 1)' },
        LEADING,
      ),
    ).toEqual(['Index Scan using mystery_idx: unknown index']);
  });
});

describe('collectIndexNames', () => {
  it('lists each index used once, in plan order', () => {
    expect(
      collectIndexNames({
        'Node Type': 'Nested Loop',
        Plans: [
          { 'Node Type': 'Index Scan', 'Index Name': 'bills_pkey', 'Index Cond': '(id = 1)' },
          {
            'Node Type': 'Bitmap Heap Scan',
            Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': 'terms_unique' }],
          },
          { 'Node Type': 'Index Scan', 'Index Name': 'bills_pkey', 'Index Cond': '(id = 2)' },
        ],
      }),
    ).toEqual(['bills_pkey', 'terms_unique']);
  });
});
