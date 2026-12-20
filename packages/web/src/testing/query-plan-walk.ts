/**
 * Reads `explain (format json)` output for the query-plan test (M2-05 design §10.2): which indexes a
 * plan uses, and every node that shows an access without a usable index.
 */
import { z } from 'zod';

/** One node of `explain (format json)` output; only the fields the walk reads. */
export interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string | undefined;
  readonly 'Index Name'?: string | undefined;
  readonly 'Index Cond'?: string | undefined;
  readonly Plans?: readonly PlanNode[] | undefined;
}

export const planNodeSchema: z.ZodType<PlanNode> = z.lazy(() =>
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

/** The `QUERY PLAN` value of one `explain (format json)` row. */
export const explainResultSchema = z.array(z.object({ Plan: planNodeSchema }));

const INDEX_NODE_TYPES: ReadonlySet<string> = new Set([
  'Index Scan',
  'Index Only Scan',
  'Bitmap Index Scan',
]);

/** Every index name the plan uses, in plan order, once each. */
export function collectIndexNames(node: PlanNode): readonly string[] {
  const here =
    INDEX_NODE_TYPES.has(node['Node Type']) && node['Index Name'] !== undefined
      ? [node['Index Name']]
      : [];
  return [...new Set([...here, ...(node.Plans ?? []).flatMap(collectIndexNames)])];
}

function mentionsColumn(condition: string, column: string): boolean {
  return new RegExp(`\\b${column}\\b`).test(condition);
}

/** What the walk needs to know about one index (from pg_index). */
export interface IndexFacts {
  readonly leadingColumn: string;
  /** `pg_get_expr(indpred)` of a partial index, e.g. `(is_current AND (bill_version_id IS NOT NULL))`; null otherwise. */
  readonly predicate: string | null;
}

/** Splits `(a AND (b IS NOT NULL))` into its top-level conjuncts `a`, `b IS NOT NULL`. */
export function splitPredicateConjuncts(predicate: string): readonly string[] {
  const unwrap = (text: string): string => {
    let trimmed = text.trim();
    while (trimmed.startsWith('(') && trimmed.endsWith(')') && closesAtEnd(trimmed)) {
      trimmed = trimmed.slice(1, -1).trim();
    }
    return trimmed;
  };
  const conjuncts: string[] = [];
  const text = unwrap(predicate);
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '(') {
      depth += 1;
    } else if (character === ')') {
      depth -= 1;
    } else if (depth === 0 && text.startsWith(' AND ', index)) {
      conjuncts.push(unwrap(text.slice(start, index)));
      start = index + ' AND '.length;
    }
  }
  conjuncts.push(unwrap(text.slice(start)));
  return conjuncts;
}

/** True when the parenthesis opening `text` closes at its last character. */
function closesAtEnd(text: string): boolean {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    depth += text[index] === '(' ? 1 : text[index] === ')' ? -1 : 0;
    if (depth === 0 && index < text.length - 1) {
      return false;
    }
  }
  return true;
}

const IDENTIFIER = '[a-z_][a-z0-9_]*';
const CONJUNCT_SHAPES: readonly {
  readonly shape: RegExp;
  readonly inStatement: (column: string) => RegExp;
}[] = [
  {
    shape: new RegExp(`^(${IDENTIFIER}) IS NOT NULL$`),
    inStatement: (c) => new RegExp(`"${c}"\\s+is\\s+not\\s+null`, 'i'),
  },
  {
    shape: new RegExp(`^(${IDENTIFIER}) IS NULL$`),
    inStatement: (c) => new RegExp(`"${c}"\\s+is\\s+null`, 'i'),
  },
  // A bare boolean column: in the WHERE as a conjunct of its own (followed by `and` or `)`).
  {
    shape: new RegExp(`^(${IDENTIFIER})$`),
    inStatement: (c) => new RegExp(`"${c}"\\s*(?:\\)|and\\b)`, 'i'),
  },
];

/**
 * Whether every conjunct of a partial index's predicate appears as a conjunct of the statement's
 * WHERE, so the statement implies the predicate. Conservative: a conjunct of any other shape (a
 * comparison with a constant, an OR) is not recognised and the answer is false. Postgres only uses a
 * partial index after proving the same implication; this check keeps the test from trusting it blindly.
 */
export function isPredicateImpliedBy(predicate: string, statementSql: string): boolean {
  return splitPredicateConjuncts(predicate).every((conjunct) =>
    CONJUNCT_SHAPES.some(({ shape, inStatement }) => {
      const match = shape.exec(conjunct);
      const column = match?.[1];
      return column !== undefined && inStatement(column).test(statementSql);
    }),
  );
}

/**
 * Every node that shows an access without a usable index: a Seq Scan; an index walk with no Index
 * Cond (unless it is an Index Scan or Index Only Scan of a partial index whose predicate the statement
 * implies: then scanning the index IS the condition); or an Index Cond that does not constrain the
 * index's leading column (a full walk filtered on a later column).
 */
export function findUnindexedAccess(
  node: PlanNode,
  indexes: ReadonlyMap<string, IndexFacts>,
  statementSql: string,
): readonly string[] {
  const problems: string[] = [];
  const nodeType = node['Node Type'];
  const relation = node['Relation Name'] ?? '?';
  if (nodeType === 'Seq Scan') {
    problems.push(`Seq Scan on ${relation}`);
  }
  const checkIndexNode = (indexNode: PlanNode, onRelation: string): void => {
    const indexName = indexNode['Index Name'] ?? '?';
    const condition = indexNode['Index Cond'];
    const facts = indexes.get(indexName);
    if (facts === undefined) {
      problems.push(`${indexNode['Node Type']} using ${indexName}: unknown index`);
      return;
    }
    if (condition === undefined) {
      const isPartialScanOfImpliedPredicate =
        indexNode['Node Type'] !== 'Bitmap Index Scan' &&
        facts.predicate !== null &&
        isPredicateImpliedBy(facts.predicate, statementSql);
      if (!isPartialScanOfImpliedPredicate) {
        problems.push(
          `${indexNode['Node Type']} using ${indexName} on ${onRelation} without an Index Cond`,
        );
      }
      return;
    }
    if (!mentionsColumn(condition, facts.leadingColumn)) {
      problems.push(
        `${indexNode['Node Type']} using ${indexName} on ${onRelation}: Index Cond ${condition} does not constrain the leading column ${facts.leadingColumn}`,
      );
    }
  };
  if (nodeType === 'Index Scan' || nodeType === 'Index Only Scan') {
    checkIndexNode(node, relation);
  }
  if (nodeType === 'Bitmap Heap Scan') {
    for (const child of node.Plans ?? []) {
      if (child['Node Type'] === 'Bitmap Index Scan') {
        checkIndexNode(child, relation);
      }
    }
  }
  const children = (node.Plans ?? []).filter(
    (child) => !(nodeType === 'Bitmap Heap Scan' && child['Node Type'] === 'Bitmap Index Scan'),
  );
  return [
    ...problems,
    ...children.flatMap((child) => findUnindexedAccess(child, indexes, statementSql)),
  ];
}
