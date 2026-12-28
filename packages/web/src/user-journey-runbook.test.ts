/**
 * The acceptance runbook cannot drift from the site (M2-27): every sentence it quotes is still in the
 * file it names, every route and every lookup outcome is covered, and every step, recipe, test file
 * and card it mentions exists. When a quote fails because copy changed on purpose, update
 * docs/runbooks/user-journey-acceptance.md (its Appendix E explains the syntax).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LOOKUP_COPY } from './server/lookup/lookup-copy.js';
import { CORRECTIONS_EMAIL_ADDRESS } from './server/methodology/site-operator.js';
import {
  isLineBasedSource,
  removeWholeLineComments,
  sourceContainsQuote,
} from './testing/quote-in-source.js';
import {
  type CoverageRow,
  parseRunbookDocument,
  type RunbookQuote,
} from './testing/runbook-document.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RUNBOOK_PATH = 'docs/runbooks/user-journey-acceptance.md';
const PAGES_DIRECTORY = join(REPOSITORY_ROOT, 'packages/web/src/pages');
const CARDS_DIRECTORY = join(REPOSITORY_ROOT, 'kanban/cards');

/** Outcomes the lookup's title maps do not name: the 303 to /lookup, and Caddy's own 503 page. */
const OUTCOMES_WITHOUT_A_TITLE = ['redirect', 'restarting'] as const;
/** Exact, so a quote dropped by accident is noticed. Change it when you add or remove a quote. */
const QUOTE_COUNT = 168;
const FEWEST_SOURCES = 15;
const CHECKLIST_TEXT_LIMIT = 45;
const ACCESSIBILITY_STEP_IDS = ['7.1', '7.2', '7.3', '7.4', '7.5', '7.6', '7.7', '7.8', '7.9'];
const PRIVACY_WARNING =
  "**Never type a real home address during a test, yours or anyone else's. Use only the test addresses below.**";

const TEST_FILE_PATH = /\b(?:packages|tools)\/[\w./[\]-]+\.test\.ts\b/g;
const CARD_ID = /\bM\d+-\d+\b/g;

const markdown = readFileSync(join(REPOSITORY_ROOT, RUNBOOK_PATH), 'utf8');
const runbook = parseRunbookDocument(markdown);
const stepIds = runbook.steps.map((step) => step.id);

/** The words of the source file at `sourcePath`, comments removed, or why it cannot be read. */
function readQuotedSource(
  sourcePath: string,
): { readonly source: string } | { readonly problem: string } {
  const absolutePath = resolve(REPOSITORY_ROOT, sourcePath);
  if (sourcePath.split('/').includes('..') || !absolutePath.startsWith(REPOSITORY_ROOT)) {
    return { problem: 'is outside the repository' };
  }
  if (!existsSync(absolutePath)) {
    return { problem: 'does not exist' };
  }
  return { source: removeWholeLineComments(readFileSync(absolutePath, 'utf8'), sourcePath) };
}

function quoteFailures(sourcePath: string, quotes: readonly RunbookQuote[]): readonly string[] {
  const read = readQuotedSource(sourcePath);
  if ('problem' in read) {
    return [`runbook line ${quotes[0]?.line}: the source ${sourcePath} ${read.problem}.`];
  }
  const lineIsRun = isLineBasedSource(sourcePath);
  return quotes
    .filter((quote) => !sourceContainsQuote(read.source, quote.text, lineIsRun))
    .map(
      (quote) =>
        `runbook line ${quote.line}: "${quote.text}" is not in ${sourcePath}. If the copy changed on purpose, update the runbook.`,
    );
}

/** Rows whose steps or recipes the runbook does not have. */
function unknownReferences(rows: readonly CoverageRow[]): readonly string[] {
  return rows.flatMap((row) =>
    [
      ...row.stepIds.filter((id) => !stepIds.includes(id)),
      ...row.recipeIds.filter((id) => !runbook.recipeIds.includes(id)),
    ].map((id) => `runbook line ${row.line}: "${row.key}" names ${id}, which does not exist.`),
  );
}

describe('user-journey acceptance runbook (M2-27)', () => {
  it('quotes only sentences that are still in their source files (AC2)', () => {
    const sourcePaths = [...new Set(runbook.quotes.map((quote) => quote.sourcePath))];
    const failures = sourcePaths.flatMap((sourcePath) =>
      quoteFailures(
        sourcePath,
        runbook.quotes.filter((quote) => quote.sourcePath === sourcePath),
      ),
    );
    expect(failures).toEqual([]);
    expect(
      runbook.quotes.length,
      `the runbook's expect blocks no longer hold ${QUOTE_COUNT} quotes. If you added or removed some on purpose, set QUOTE_COUNT in user-journey-runbook.test.ts to the new number.`,
    ).toBe(QUOTE_COUNT);
    expect(sourcePaths.length).toBeGreaterThanOrEqual(FEWEST_SOURCES);
  });

  it('covers every route file with at least one step (AC1)', () => {
    const routeFiles = readdirSync(PAGES_DIRECTORY, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(PAGES_DIRECTORY, join(entry.parentPath, entry.name)));
    expect(runbook.routeCoverage.map((row) => row.key).sort()).toEqual(routeFiles.sort());
    expect(
      runbook.routeCoverage.filter((row) => row.stepIds.length === 0).map((row) => row.key),
      'routes without a step',
    ).toEqual([]);
    expect(unknownReferences(runbook.routeCoverage)).toEqual([]);
  });

  it('covers every lookup outcome with a step, a recipe or a test (AC1)', () => {
    const outcomes = [
      ...Object.keys(LOOKUP_COPY.resolved.addressList).map((list) => `resolved/${list}`),
      ...Object.keys(LOOKUP_COPY.miss.titles),
      ...Object.keys(LOOKUP_COPY.problems.titles),
      ...OUTCOMES_WITHOUT_A_TITLE,
    ];
    expect(runbook.outcomeCoverage.map((row) => row.key).sort()).toEqual(outcomes.sort());
    expect(
      runbook.outcomeCoverage
        .filter((row) => [...row.stepIds, ...row.recipeIds, ...row.testFiles].length === 0)
        .map((row) => row.key),
      'outcomes nothing covers',
    ).toEqual([]);
    expect(unknownReferences(runbook.outcomeCoverage)).toEqual([]);
  });

  it('names only test files that exist', () => {
    const named = new Set([
      ...[...markdown.matchAll(TEST_FILE_PATH)].map(([path]) => path),
      ...[...runbook.routeCoverage, ...runbook.outcomeCoverage].flatMap((row) => row.testFiles),
    ]);
    expect(named.size).toBeGreaterThan(0);
    expect([...named].filter((path) => !existsSync(join(REPOSITORY_ROOT, path)))).toEqual([]);
  });

  it('gives every step its four labels and an owner', () => {
    expect(
      runbook.steps
        .filter((step) => step.missingLabels.length > 0)
        .map((step) => `${step.id} (line ${step.line}) lacks ${step.missingLabels.join(', ')}`),
    ).toEqual([]);
    expect(
      runbook.steps.filter((step) => step.ownerCardIds.length === 0).map((step) => step.id),
      'steps without an owner card',
    ).toEqual([]);
  });

  it('names only cards that exist', () => {
    const cardIds = new Set(
      readdirSync(CARDS_DIRECTORY).flatMap((name) => /^M\d+-\d+/.exec(name)?.[0] ?? []),
    );
    const named = new Set([...markdown.matchAll(CARD_ID)].map(([cardId]) => cardId));
    expect([...named].filter((cardId) => !cardIds.has(cardId))).toEqual([]);
  });

  it('checks accessibility on every page type, with a grid row and column for each check (AC3)', () => {
    expect(stepIds).toEqual(expect.arrayContaining([...ACCESSIBILITY_STEP_IDS]));
    const grid = markdown.split('### Accessibility grid')[1] ?? '';
    expect(grid).toMatch(/^\| Step \| Page \| K \| V \| Z \| M \| C \|$/m);
    expect([...grid.matchAll(/^\| (7\.\d+) \|/gm)].map(([, id]) => id)).toEqual(
      ACCESSIBILITY_STEP_IDS,
    );
  });

  it('lists every step in the results template, in order', () => {
    expect(runbook.resultsStepIds).toEqual(stepIds);
  });

  it('keeps the phone checklist short and made of real steps', () => {
    const { checklistStepIds } = runbook;
    expect(checklistStepIds.length).toBeGreaterThan(0);
    expect(checklistStepIds.filter((id) => !stepIds.includes(id))).toEqual([]);
    expect(new Set(checklistStepIds).size).toBe(checklistStepIds.length);
    const texts = [...markdown.matchAll(/^- \[ \] \d+\.\d+ (.+)$/gm)].map(([, text = '']) => text);
    expect(texts).toHaveLength(checklistStepIds.length);
    expect(texts.filter((text) => text.length > CHECKLIST_TEXT_LIMIT)).toEqual([]);
  });

  it('warns against typing a home address, and never repeats the corrections address', () => {
    const collapsed = markdown.replace(/\s+/g, ' ');
    expect(collapsed).toContain(PRIVACY_WARNING);
    expect(markdown.includes(CORRECTIONS_EMAIL_ADDRESS)).toBe(false);
  });
});
