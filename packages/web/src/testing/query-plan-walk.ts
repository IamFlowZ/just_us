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

/**
 * Every node that shows an access without a usable index: a Seq Scan; an index walk with no Index
 * Cond; or an Index Cond that does not constrain the index's leading column (a full walk filtered on a
 * later column). `leadingColumnOf` maps index name → its first column.
 */
export function findUnindexedAccess(
  node: PlanNode,
  leadingColumnOf: ReadonlyMap<string, string>,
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
    if (condition === undefined) {
      problems.push(
        `${indexNode['Node Type']} using ${indexName} on ${onRelation} without an Index Cond`,
      );
      return;
    }
    const leading = leadingColumnOf.get(indexName);
    if (leading === undefined) {
      problems.push(`${indexNode['Node Type']} using ${indexName}: unknown index`);
    } else if (!mentionsColumn(condition, leading)) {
      problems.push(
        `${indexNode['Node Type']} using ${indexName} on ${onRelation}: Index Cond ${condition} does not constrain the leading column ${leading}`,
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
  return [...problems, ...children.flatMap((child) => findUnindexedAccess(child, leadingColumnOf))];
}
