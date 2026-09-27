/**
 * Renders the file-based kanban board under kanban/cards.
 *
 *   just board            columns with every card
 *   just board --json     machine-readable card list
 *   just card M1-04       print one card
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

export const CARD_STATUSES = [
  'backlog',
  'research',
  'design',
  'design-approval',
  'implementation',
  'testing',
  'review',
  'final-approval',
  'done',
  'blocked',
] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];

const HUMAN_GATES: ReadonlySet<CardStatus> = new Set(['design-approval', 'final-approval']);

const approvalSchema = z
  .object({ by: z.string(), date: z.string(), note: z.string().optional() })
  .nullable();

const frontmatterSchema = z.object({
  id: z.string().regex(/^M\d+-\d{2}$/, 'card ids look like M1-04'),
  title: z.string().min(1),
  milestone: z.string().min(1),
  status: z.enum(CARD_STATUSES),
  depends_on: z.array(z.string()).default([]),
  branch: z.string().nullable().default(null),
  approvals: z.object({ design: approvalSchema, final: approvalSchema }).default({
    design: null,
    final: null,
  }),
  created: z.coerce.string(),
  updated: z.coerce.string(),
});

export interface Card {
  readonly id: string;
  readonly title: string;
  readonly milestone: string;
  readonly status: CardStatus;
  readonly dependsOn: readonly string[];
  readonly branch: string | null;
  readonly designApproved: boolean;
  readonly finalApproved: boolean;
  readonly updated: string;
  readonly file: string;
}

export class CardParseError extends Error {
  readonly file: string;

  constructor(file: string, detail: string) {
    super(`${file}: ${detail}`);
    this.name = 'CardParseError';
    this.file = file;
  }
}

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function parseCard(markdown: string, file: string): Card {
  const match = FRONTMATTER_PATTERN.exec(markdown);
  if (!match?.[1]) {
    throw new CardParseError(file, 'missing YAML frontmatter block');
  }
  const parsed = frontmatterSchema.safeParse(parseYaml(match[1]));
  if (!parsed.success) {
    throw new CardParseError(file, parsed.error.issues.map((i) => i.message).join('; '));
  }
  const fm = parsed.data;
  return {
    id: fm.id,
    title: fm.title,
    milestone: fm.milestone,
    status: fm.status,
    dependsOn: fm.depends_on,
    branch: fm.branch,
    designApproved: fm.approvals.design !== null,
    finalApproved: fm.approvals.final !== null,
    updated: fm.updated,
    file,
  };
}

export async function loadCards(cardsDir: string): Promise<readonly Card[]> {
  const entries = await readdir(cardsDir);
  const files = entries.filter((name) => name.endsWith('.md')).sort();
  return Promise.all(
    files.map(async (name) => {
      const file = path.join(cardsDir, name);
      return parseCard(await readFile(file, 'utf8'), file);
    }),
  );
}

function unmetDependencies(card: Card, byId: ReadonlyMap<string, Card>): readonly string[] {
  return card.dependsOn.filter((dep) => byId.get(dep)?.status !== 'done');
}

function isApprovedAtGate(card: Card, status: CardStatus): boolean {
  if (status === 'design-approval') {
    return card.designApproved;
  }
  if (status === 'final-approval') {
    return card.finalApproved;
  }
  return false;
}

/** A gate column needs Dakota only while at least one card in it lacks its approval. */
function gateLabel(status: CardStatus, column: readonly Card[]): string {
  if (!HUMAN_GATES.has(status)) {
    return '';
  }
  const pending = column.filter((card) => !isApprovedAtGate(card, status));
  return pending.length > 0 ? '  ← needs Dakota' : '  (approved; blocked on dependencies)';
}

export function renderBoard(cards: readonly Card[]): string {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const lines: string[] = [];
  for (const status of CARD_STATUSES) {
    const column = cards.filter((card) => card.status === status);
    if (column.length === 0) {
      continue;
    }
    lines.push(`${status.toUpperCase()} (${column.length})${gateLabel(status, column)}`);
    for (const card of column) {
      const waits = unmetDependencies(card, byId);
      const suffix = waits.length > 0 && status !== 'done' ? `  waits on ${waits.join(', ')}` : '';
      const branch = card.branch ? `  [${card.branch}]` : '';
      const approved = isApprovedAtGate(card, status) ? '  ✓ approved' : '';
      lines.push(`  ${card.id}  ${card.title}${branch}${approved}${suffix}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

async function main(argv: readonly string[]): Promise<void> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cardsDir = path.join(repoRoot, 'kanban', 'cards');
  const [command, argument] = argv;

  if (command === 'card') {
    if (!argument) {
      throw new Error('usage: board card <id>');
    }
    const cards = await loadCards(cardsDir);
    const card = cards.find((c) => c.id.toLowerCase() === argument.toLowerCase());
    if (!card) {
      throw new Error(`no card with id ${argument}`);
    }
    process.stdout.write(await readFile(card.file, 'utf8'));
    return;
  }

  const cards = await loadCards(cardsDir);
  if (command === '--json') {
    process.stdout.write(`${JSON.stringify(cards, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${renderBoard(cards)}\n`);
}

const isDirectRun =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
