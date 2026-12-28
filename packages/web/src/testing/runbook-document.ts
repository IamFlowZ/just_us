/**
 * Reads docs/runbooks/user-journey-acceptance.md into the facts the drift test checks (M2-27 §3):
 * its steps, the sentences it quotes in `expect` blocks and the file each came from, the coverage
 * tables, and the step ids its phone checklist and results template list. Malformed syntax throws
 * with the line number, so a block that would silently check nothing cannot pass. Test-only; pure.
 */

export interface RunbookQuote {
  readonly sourcePath: string;
  readonly text: string;
  /** 1-based line in the runbook, for failure messages. */
  readonly line: number;
}

export const STEP_LABELS = ['Do', 'Expect', 'Record', 'Owner'] as const;
export type StepLabel = (typeof STEP_LABELS)[number];

export interface RunbookStep {
  readonly id: string;
  readonly title: string;
  readonly line: number;
  readonly ownerCardIds: readonly string[];
  readonly missingLabels: readonly StepLabel[];
}

/** A row of a coverage table: a route file or an outcome, and what covers it. */
export interface CoverageRow {
  readonly key: string;
  readonly stepIds: readonly string[];
  readonly testFiles: readonly string[];
  /** Curl recipe ids in Appendix B ('B1'). */
  readonly recipeIds: readonly string[];
  readonly line: number;
}

export interface RunbookDocument {
  readonly steps: readonly RunbookStep[];
  readonly quotes: readonly RunbookQuote[];
  readonly routeCoverage: readonly CoverageRow[];
  readonly outcomeCoverage: readonly CoverageRow[];
  readonly recipeIds: readonly string[];
  readonly checklistStepIds: readonly string[];
  readonly resultsStepIds: readonly string[];
}

/** The headings the lists live under; Appendix E of the runbook tells its editors to keep them. */
export const RUNBOOK_HEADINGS = {
  routeCoverage: 'Routes',
  outcomeCoverage: 'Lookup outcomes',
  checklist: 'Phone checklist',
  results: 'Step results',
} as const;

const EXPECT_INFO = 'expect';
const ELLIPSIS = '…';
/** A shorter part of a sentence could match almost anywhere. Placeholders and the `…` do not count. */
const FEWEST_PARTIAL_QUOTE_CHARACTERS = 12;
/** Backtick or tilde fences; as in CommonMark, only a tilde fence's info string may hold a backtick. */
const FENCE = /^(\s*)(`{3,}(?!.*`)|~{3,})(.*)$/;
const EXPECT_LIKE_INFO = /^expect/i;
const HEADING = /^#{1,6} (.+)$/;
const STEP_HEADING = /^### (\d+\.\d+) (\S.*)$/;
const STEP_LIKE_HEADING = /^#{1,6} \d+\.\d+/;
const RECIPE_HEADING = /^### (B\d+)\b/;
const LABEL_LINE = /^- \*\*(\w+):\*\*(.*)$/;
const CARD_ID = /\bM\d+-\d+\b/g;
const SOURCE_LINE = /^source: (\S+)$/;
const QUOTE_LINE = /^- (.*)$/;
const LETTER = /\p{L}/u;
const PLACEHOLDERS = /<[a-z][a-z ]*>/g;
const CHECKLIST_LINE = /^- \[ \] (\d+\.\d+) \S/;
const TABLE_LINE = /^\|(.*)\|$/;
const TABLE_DIVIDER = /^\|(?:\s*:?-+:?\s*\|)+$/;
const STEP_ID = /^\d+\.\d+$/;
const RECIPE_ID = /^B\d+$/;
const TEST_FILE = /^\S+\.test\.ts$/;
const NO_COVER = '—';
const COVERAGE_CELL_COUNT = 4;

interface NumberedLine {
  readonly text: string;
  readonly line: number;
}

/** A fenced block with its body, or one line of prose; `heading` is the nearest heading above. */
type Block =
  | ({ readonly kind: 'line'; readonly heading: string } & NumberedLine)
  | {
      readonly kind: 'fence';
      readonly heading: string;
      readonly line: number;
      readonly info: string;
      /** Not three or more backticks at the start of the line. */
      readonly misplaced: boolean;
      readonly body: readonly NumberedLine[];
    };

function fail(line: number, problem: string): never {
  throw new Error(`runbook line ${line}: ${problem}`);
}

/** Splits the document into prose lines and fenced blocks. A fence closes at one at least as long. */
function readBlocks(markdown: string): readonly Block[] {
  const lines = markdown.split(/\r?\n/).map((text, index) => ({ text, line: index + 1 }));
  const blocks: Block[] = [];
  let heading = '';
  let index = 0;
  while (index < lines.length) {
    const current = lines[index];
    if (current === undefined) {
      break;
    }
    const fence = FENCE.exec(current.text);
    if (fence === null) {
      heading = HEADING.exec(current.text)?.[1]?.trim() ?? heading;
      blocks.push({ kind: 'line', heading, ...current });
      index += 1;
      continue;
    }
    const [, indent = '', marker = '', info = ''] = fence;
    const closingFence = new RegExp(`^\\s*${marker.charAt(0)}{${marker.length},}\\s*$`);
    const closingOffset = lines.slice(index + 1).findIndex(({ text }) => closingFence.test(text));
    if (closingOffset === -1) {
      fail(current.line, 'this code fence is never closed');
    }
    const body = lines.slice(index + 1, index + 1 + closingOffset);
    const misplaced = indent !== '' || !marker.startsWith('`');
    blocks.push({ kind: 'fence', heading, line: current.line, info: info.trim(), misplaced, body });
    index += closingOffset + 2;
  }
  return blocks;
}

function readExpectBlock(
  blockLine: number,
  body: readonly NumberedLine[],
): readonly RunbookQuote[] {
  const [first, ...rest] = body.filter(({ text }) => text.trim() !== '');
  const sourcePath = SOURCE_LINE.exec(first?.text ?? '')?.[1];
  if (sourcePath === undefined) {
    fail(blockLine, 'an expect block must start with "source: <path>"');
  }
  const quotes: RunbookQuote[] = [];
  for (const { text, line } of rest) {
    if (SOURCE_LINE.test(text)) {
      fail(line, 'an expect block names one source; start another block');
    }
    const quoteStart = QUOTE_LINE.exec(text)?.[1];
    if (quoteStart !== undefined) {
      quotes.push({ sourcePath, text: quoteStart.trim(), line });
      continue;
    }
    const previous = quotes.pop();
    if (previous === undefined) {
      fail(line, 'a quote must start with "- "');
    }
    quotes.push({ ...previous, text: `${previous.text} ${text.trim()}` });
  }
  if (quotes.length === 0) {
    fail(blockLine, 'this expect block has no quotes');
  }
  for (const quote of quotes) {
    const ownText = quote.text.replace(PLACEHOLDERS, '').replaceAll(ELLIPSIS, '').trim();
    if (!LETTER.test(ownText)) {
      fail(quote.line, 'this quote has no words of its own');
    }
    const isPartial = quote.text.startsWith(ELLIPSIS) || quote.text.endsWith(ELLIPSIS);
    if (isPartial && ownText.length < FEWEST_PARTIAL_QUOTE_CHARACTERS) {
      fail(
        quote.line,
        `a quote with "${ELLIPSIS}" needs at least ${FEWEST_PARTIAL_QUOTE_CHARACTERS} characters of the source's text`,
      );
    }
  }
  return quotes;
}

function readQuotes(blocks: readonly Block[]): readonly RunbookQuote[] {
  return blocks.flatMap((block) => {
    if (block.kind !== 'fence' || !EXPECT_LIKE_INFO.test(block.info)) {
      return [];
    }
    if (block.info !== EXPECT_INFO || block.misplaced) {
      fail(block.line, 'write an expect block as ```expect at the start of the line');
    }
    return readExpectBlock(block.line, block.body);
  });
}

function readSteps(blocks: readonly Block[]): readonly RunbookStep[] {
  const steps: { id: string; title: string; line: number; labels: Map<string, string> }[] = [];
  let inStep = false;
  let currentLabel: string | undefined;
  for (const block of blocks) {
    if (block.kind !== 'line') {
      currentLabel = undefined;
      continue;
    }
    const { text, line } = block;
    if (HEADING.test(text)) {
      const [, id, title] = STEP_HEADING.exec(text) ?? [];
      inStep = id !== undefined && title !== undefined;
      currentLabel = undefined;
      if (id === undefined || title === undefined) {
        if (STEP_LIKE_HEADING.test(text)) {
          fail(line, 'write a step heading as "### <section>.<number> <title>"');
        }
        continue;
      }
      const earlier = steps.find((step) => step.id === id);
      if (earlier !== undefined) {
        fail(line, `step ${id} already exists on line ${earlier.line}`);
      }
      steps.push({ id, title: title.trim(), line, labels: new Map() });
      continue;
    }
    if (!inStep) {
      continue;
    }
    const labels = steps.at(-1)?.labels;
    const [, label, value = ''] = LABEL_LINE.exec(text) ?? [];
    if (label !== undefined) {
      if (labels?.has(label)) {
        fail(line, `step ${steps.at(-1)?.id} already has the label "${label}"`);
      }
      currentLabel = label;
      labels?.set(label, value.trim());
    } else if (text.trim() === '') {
      currentLabel = undefined;
    } else if (currentLabel !== undefined) {
      labels?.set(currentLabel, `${labels.get(currentLabel) ?? ''} ${text.trim()}`.trim());
    }
  }
  return steps.map(({ id, title, line, labels }) => ({
    id,
    title,
    line,
    ownerCardIds: [...(labels.get('Owner') ?? '').matchAll(CARD_ID)].map(([cardId]) => cardId),
    missingLabels: STEP_LABELS.filter((label) => (labels.get(label) ?? '') === ''),
  }));
}

/** The cells of each body row of the tables under `heading` (header and divider rows dropped). */
function readTableRows(
  lines: readonly NumberedLine[],
): readonly { readonly cells: readonly string[]; readonly line: number }[] {
  return lines.flatMap(({ text, line }, index) => {
    const inner = TABLE_LINE.exec(text.trim())?.[1];
    const nextText = lines[index + 1]?.text.trim() ?? '';
    if (inner === undefined || TABLE_DIVIDER.test(text.trim()) || TABLE_DIVIDER.test(nextText)) {
      return [];
    }
    return [{ cells: inner.split('|').map((cell) => cell.trim()), line }];
  });
}

function proseUnder(blocks: readonly Block[], heading: string): readonly NumberedLine[] {
  return blocks.flatMap((block) =>
    block.kind === 'line' && block.heading === heading ? [block] : [],
  );
}

/** Comma-separated values without their backticks; `—` is an empty cell. */
function readCell(cell: string, valid: RegExp, line: number): readonly string[] {
  if (cell === NO_COVER) {
    return [];
  }
  const values = cell.split(',').map((value) => value.trim().replace(/^`(.*)`$/, '$1'));
  for (const value of values) {
    if (!valid.test(value)) {
      fail(line, `"${value}" is not valid in this column (write ${NO_COVER} for nothing)`);
    }
  }
  return values;
}

function readCoverage(blocks: readonly Block[], heading: string): readonly CoverageRow[] {
  const rows = readTableRows(proseUnder(blocks, heading)).map(({ cells, line }): CoverageRow => {
    const [keyCell = '', stepCell = '', recipeCell = '', testCell = ''] = cells;
    const key = /^`([^`]+)`$/.exec(keyCell)?.[1];
    if (cells.length !== COVERAGE_CELL_COUNT || key === undefined) {
      fail(line, 'a coverage row is | `key` | steps | recipes | test files |');
    }
    return {
      key,
      stepIds: readCell(stepCell, STEP_ID, line),
      recipeIds: readCell(recipeCell, RECIPE_ID, line),
      testFiles: readCell(testCell, TEST_FILE, line),
      line,
    };
  });
  rows.forEach((row, index) => {
    const earlier = rows.slice(0, index).find(({ key }) => key === row.key);
    if (earlier !== undefined) {
      fail(row.line, `"${row.key}" already has a row on line ${earlier.line}`);
    }
  });
  return rows;
}

function readChecklist(blocks: readonly Block[]): readonly string[] {
  return proseUnder(blocks, RUNBOOK_HEADINGS.checklist).flatMap(({ text, line }) => {
    if (!text.startsWith('- [')) {
      return [];
    }
    const id = CHECKLIST_LINE.exec(text)?.[1];
    return id === undefined ? fail(line, 'write a checklist line as "- [ ] 2.2 <text>"') : [id];
  });
}

function readResults(blocks: readonly Block[]): readonly string[] {
  return readTableRows(proseUnder(blocks, RUNBOOK_HEADINGS.results)).map(({ cells, line }) => {
    const [id = ''] = cells;
    return STEP_ID.test(id) ? id : fail(line, 'a results row starts with a step id');
  });
}

/** Reads the runbook. Throws Error naming the line on malformed syntax. Pure. */
export function parseRunbookDocument(markdown: string): RunbookDocument {
  const blocks = readBlocks(markdown);
  return {
    steps: readSteps(blocks),
    quotes: readQuotes(blocks),
    routeCoverage: readCoverage(blocks, RUNBOOK_HEADINGS.routeCoverage),
    outcomeCoverage: readCoverage(blocks, RUNBOOK_HEADINGS.outcomeCoverage),
    recipeIds: blocks.flatMap((block) =>
      block.kind === 'line' ? (RECIPE_HEADING.exec(block.text)?.[1] ?? []) : [],
    ),
    checklistStepIds: readChecklist(blocks),
    resultsStepIds: readResults(blocks),
  };
}
