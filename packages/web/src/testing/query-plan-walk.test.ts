import { describe, expect, it } from 'vitest';
import {
  collectIndexNames,
  findUnindexedAccess,
  type IndexFacts,
  isPredicateImpliedBy,
  type PlanNode,
  splitPredicateConjuncts,
} from './query-plan-walk.js';

/** Predicate text exactly as pg_get_expr prints the schema's partial index. */
const CURRENT_BILL_VERSION_PREDICATE = '(is_current AND (bill_version_id IS NOT NULL))';

const INDEXES: ReadonlyMap<string, IndexFacts> = new Map([
  ['bills_pkey', { leadingColumn: 'id', predicate: null }],
  ['terms_unique', { leadingColumn: 'legislator_id', predicate: null }],
  ['legislators_slug_unique', { leadingColumn: 'slug', predicate: null }],
  ['bill_actions_bill_id_source_key_unique', { leadingColumn: 'bill_id', predicate: null }],
  [
    'summaries_current_bv_idx',
    { leadingColumn: 'bill_version_id', predicate: CURRENT_BILL_VERSION_PREDICATE },
  ],
]);

/** Abridged B4 as Drizzle renders it: the WHERE carries both conjuncts of the partial predicate. */
const B4_SQL =
  'select "summaries"."generator" from "bill_versions" inner join "summaries" on "summaries"."bill_version_id" = "bill_versions"."id" where ("bill_versions"."bill_id" = any($1::uuid[]) and "bill_versions"."removed_at" is null and "summaries"."bill_version_id" is not null and "summaries"."is_current" and "summaries"."model" is null)';

const PARTIAL_SCAN: PlanNode = {
  'Node Type': 'Index Scan',
  'Relation Name': 'summaries',
  'Index Name': 'summaries_current_bv_idx',
};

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
    expect(findUnindexedAccess(plan, INDEXES, 'select 1')).toEqual([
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
    expect(findUnindexedAccess(plan, INDEXES, 'select 1')).toEqual([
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
    expect(findUnindexedAccess(plan, INDEXES, 'select 1')).toHaveLength(1);
    expect(
      findUnindexedAccess({ ...plan, 'Index Cond': '(id = v.bill_id)' }, INDEXES, 'select 1'),
    ).toEqual([]);
  });

  it('flags an index it does not know', () => {
    expect(
      findUnindexedAccess(
        { 'Node Type': 'Index Scan', 'Index Name': 'mystery_idx', 'Index Cond': '(x = 1)' },
        INDEXES,
        'select 1',
      ),
    ).toEqual(['Index Scan using mystery_idx: unknown index']);
  });

  it('accepts a conditionless scan of a partial index whose predicate the statement implies (B4)', () => {
    expect(findUnindexedAccess(PARTIAL_SCAN, INDEXES, B4_SQL)).toEqual([]);
    expect(
      findUnindexedAccess({ ...PARTIAL_SCAN, 'Node Type': 'Index Only Scan' }, INDEXES, B4_SQL),
    ).toEqual([]);
  });

  it('flags the same scan when the statement does not imply the predicate', () => {
    const withoutIsCurrent = B4_SQL.replace(' and "summaries"."is_current"', '');
    expect(findUnindexedAccess(PARTIAL_SCAN, INDEXES, withoutIsCurrent)).toEqual([
      'Index Scan using summaries_current_bv_idx on summaries without an Index Cond',
    ]);
  });

  it('still flags a conditionless bitmap scan of an implied partial index', () => {
    const bitmap: PlanNode = {
      'Node Type': 'Bitmap Heap Scan',
      'Relation Name': 'summaries',
      Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': 'summaries_current_bv_idx' }],
    };
    expect(findUnindexedAccess(bitmap, INDEXES, B4_SQL)).toEqual([
      'Bitmap Index Scan using summaries_current_bv_idx on summaries without an Index Cond',
    ]);
  });
});

describe('splitPredicateConjuncts', () => {
  it('splits top-level AND and strips wrapping parentheses', () => {
    expect(splitPredicateConjuncts(CURRENT_BILL_VERSION_PREDICATE)).toEqual([
      'is_current',
      'bill_version_id IS NOT NULL',
    ]);
    expect(splitPredicateConjuncts('(end_on IS NULL)')).toEqual(['end_on IS NULL']);
    expect(splitPredicateConjuncts('((model IS NULL) AND (bill_version_id IS NOT NULL))')).toEqual([
      'model IS NULL',
      'bill_version_id IS NOT NULL',
    ]);
  });

  it('keeps a parenthesised OR together as one conjunct', () => {
    expect(splitPredicateConjuncts('((a IS NULL) OR (b IS NULL))')).toEqual([
      '(a IS NULL) OR (b IS NULL)',
    ]);
  });
});

describe('isPredicateImpliedBy', () => {
  it('needs every conjunct in the statement', () => {
    expect(isPredicateImpliedBy(CURRENT_BILL_VERSION_PREDICATE, B4_SQL)).toBe(true);
    expect(
      isPredicateImpliedBy(
        CURRENT_BILL_VERSION_PREDICATE,
        B4_SQL.replace('"summaries"."bill_version_id" is not null and ', ''),
      ),
    ).toBe(false);
  });

  it('does not read IS NOT NULL as IS NULL, nor a compared column as a bare boolean', () => {
    expect(isPredicateImpliedBy('(model IS NULL)', 'where "model" is not null')).toBe(false);
    expect(isPredicateImpliedBy('is_current', 'where ("is_current" = $1)')).toBe(false);
  });

  it('fails closed on a conjunct shape it does not recognise', () => {
    expect(isPredicateImpliedBy("((review_status)::text = 'pending_review'::text)", B4_SQL)).toBe(
      false,
    );
    expect(isPredicateImpliedBy('((a IS NULL) OR (b IS NULL))', 'where "a" is null')).toBe(false);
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
