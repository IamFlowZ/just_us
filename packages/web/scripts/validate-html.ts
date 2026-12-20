/**
 * `web-check` step: html-validate over every built page, through its own CLI and the package's
 * .htmlvalidate.json (so every rule, `long-title` included, applies exactly as before). The CLI
 * validates files one after another on one core; at full-site scale (6,372 pages) that took 82 to
 * 115 s, so the page list is cut into batches run a few CLI processes at a time. Every batch runs
 * to completion (or is killed at its timeout) and every failing batch is named by its index and
 * first and last page, with its report. A dist with no pages fails, as the old glob did.
 */
import { spawn } from 'node:child_process';
import { globSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listBuiltPagePaths, readBuiltSite } from './built-site.js';
import { runWebScript } from './run-web-script.js';

/** Pages per CLI run: amortises its start-up while keeping argument lists far below ARG_MAX. */
export const VALIDATION_BATCH_SIZE = 400;
/** CLI processes at once; each holds one page at a time, so memory stays flat. */
export const MAX_CONCURRENT_VALIDATIONS = 4;

/**
 * A batch is killed after BATCH_TIMEOUT_BASE_SECONDS plus BATCH_TIMEOUT_SECONDS_PER_PAGE for each
 * of its pages: about 7 minutes for a full batch, against roughly 35 s seen under heavy load (M2-16),
 * so only a hung CLI reaches it, and a small batch that hangs is given up on quickly.
 */
export const BATCH_TIMEOUT_BASE_SECONDS = 20;
export const BATCH_TIMEOUT_SECONDS_PER_PAGE = 1;
const MILLISECONDS_PER_SECOND = 1000;
/** Lines of one failed batch's report that are printed; the rest are counted, not shown. */
export const MAX_REPORT_LINES_PER_BATCH = 200;
/** Characters fs.globSync (which the html-validate CLI runs every argument through) treats as syntax. */
const GLOB_METACHARACTERS = /[[\]*?{}]/g;

const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const HTML_VALIDATE_CONFIG = join(WEB_PACKAGE_ROOT, '.htmlvalidate.json');
/** The CLI script (bin entries are not package exports, so resolved from its package.json). */
const HTML_VALIDATE_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('html-validate/package.json'))),
  'bin',
  'html-validate.mjs',
);

/** Splits page paths into consecutive batches of at most `batchSize`. Pure. */
export function planValidationBatches(
  pagePaths: readonly string[],
  batchSize: number = VALIDATION_BATCH_SIZE,
): readonly (readonly string[])[] {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError(`batch size must be a positive integer, got ${batchSize}`);
  }
  return Array.from({ length: Math.ceil(pagePaths.length / batchSize) }, (_, index) =>
    pagePaths.slice(index * batchSize, (index + 1) * batchSize),
  );
}

/** How long a batch of `pageCount` pages may run before it is killed. Pure. */
export function batchTimeoutMilliseconds(pageCount: number): number {
  return (
    (BATCH_TIMEOUT_BASE_SECONDS + BATCH_TIMEOUT_SECONDS_PER_PAGE * pageCount) *
    MILLISECONDS_PER_SECOND
  );
}

export type BatchOutcome =
  | { readonly kind: 'passed' }
  /** The CLI exited non-zero; `report` is its stdout and stderr. */
  | { readonly kind: 'failed'; readonly exitCode: number; readonly report: string }
  | { readonly kind: 'killed'; readonly signal: string; readonly report: string }
  | { readonly kind: 'timedOut'; readonly timeoutMilliseconds: number; readonly report: string };

/** The heading printed above a failed batch's report: its 1-based index and page range. Pure. */
export function describeFailedBatch(
  batchIndex: number,
  batchCount: number,
  pagePaths: readonly string[],
  outcome: Exclude<BatchOutcome, { readonly kind: 'passed' }>,
): string {
  const range = `${pagePaths[0] ?? '(none)'} .. ${pagePaths.at(-1) ?? '(none)'}, ${pagePaths.length} page(s)`;
  const cause =
    outcome.kind === 'failed'
      ? `html-validate exited ${outcome.exitCode}`
      : outcome.kind === 'killed'
        ? `html-validate was killed by ${outcome.signal}`
        : `html-validate timed out after ${outcome.timeoutMilliseconds / MILLISECONDS_PER_SECOND} s and was killed`;
  return `batch ${batchIndex + 1} of ${batchCount} (${range}): ${cause}`;
}

/**
 * A page path as a glob that matches only itself: each metacharacter becomes a one-character class
 * ('hb[1]' → 'hb[[]1[]]'); the CLI globs every argument, and fs.globSync ignores backslash escapes.
 * Brace expansion runs before classes are parsed, so in a path with a brace each comma becomes '?'
 * (otherwise '[{]b,c[}]' still splits at the comma); findUnmatchedGlobPaths catches the rare
 * sibling that '?' could also match.
 */
export function escapeGlobPath(pagePath: string): string {
  const classed = pagePath.replace(GLOB_METACHARACTERS, (character) => `[${character}]`);
  return /[{}]/.test(pagePath) ? classed.replaceAll(',', '?') : classed;
}

/**
 * The page paths whose escaped glob does not match exactly that file under `directory`, checked
 * with the same fs.globSync the CLI uses, so no page can be skipped silently. Empty when all match.
 */
export function findUnmatchedGlobPaths(
  directory: string,
  pagePaths: readonly string[],
): readonly string[] {
  return pagePaths.filter((pagePath) => {
    const matches = globSync(escapeGlobPath(pagePath), { cwd: directory });
    return matches.length !== 1 || matches[0] !== pagePath;
  });
}

/** The first `maxLines` lines of a report, then a count of the lines left out. Pure. */
export function capReportLines(
  report: string,
  maxLines: number = MAX_REPORT_LINES_PER_BATCH,
): string {
  const lines = report.trimEnd().split('\n');
  if (lines.length <= maxLines) {
    return lines.join('\n');
  }
  return [...lines.slice(0, maxLines), `… and ${lines.length - maxLines} more lines`].join('\n');
}

/** Runs `tasks` with at most `limit` in flight; results keep the tasks' order. */
export async function runWithConcurrencyLimit<Result>(
  tasks: readonly (() => Promise<Result>)[],
  limit: number,
): Promise<readonly Result[]> {
  const results: Result[] = new Array(tasks.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < tasks.length; index = next++) {
      const task = tasks[index];
      if (task !== undefined) {
        results[index] = await task();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

function validateBatch(directory: string, pagePaths: readonly string[]): Promise<BatchOutcome> {
  const timeoutMilliseconds = batchTimeoutMilliseconds(pagePaths.length);
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [HTML_VALIDATE_CLI, '--config', HTML_VALIDATE_CONFIG, ...pagePaths.map(escapeGlobPath)],
      { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const chunks: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMilliseconds);
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (exitCode, signal) => {
      clearTimeout(timer);
      const report = Buffer.concat(chunks).toString('utf8');
      if (timedOut) {
        resolve({ kind: 'timedOut', timeoutMilliseconds, report });
      } else if (signal !== null) {
        resolve({ kind: 'killed', signal, report });
      } else if (exitCode !== 0) {
        resolve({ kind: 'failed', exitCode: exitCode ?? 1, report });
      } else {
        resolve({ kind: 'passed' });
      }
    });
  });
}

const isDirectRun = process.argv[1]?.endsWith('validate-html.ts') === true;
if (isDirectRun) {
  runWebScript(async () => {
    const directory = process.argv[2];
    if (directory === undefined) {
      throw new Error('usage: validate-html.ts <dist/client directory>');
    }
    const pagePaths = listBuiltPagePaths(await readBuiltSite(directory));
    if (pagePaths.length === 0) {
      console.error(`html-validate: no .html pages under ${directory}; is the site built?`);
      process.exitCode = 1;
      return;
    }
    const unmatched = findUnmatchedGlobPaths(directory, pagePaths);
    if (unmatched.length > 0) {
      console.error(
        `html-validate: ${unmatched.length} page path(s) cannot be passed to the CLI as a glob that matches only that page:`,
      );
      console.error(unmatched.map((pagePath) => `  ${pagePath}`).join('\n'));
      process.exitCode = 1;
      return;
    }
    const batches = planValidationBatches(pagePaths);
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENT_VALIDATIONS, availableParallelism()));
    const outcomes = await runWithConcurrencyLimit(
      batches.map((batch) => () => validateBatch(directory, batch)),
      concurrency,
    );
    let failedCount = 0;
    outcomes.forEach((outcome, index) => {
      if (outcome.kind === 'passed') {
        return;
      }
      failedCount += 1;
      console.error(describeFailedBatch(index, batches.length, batches[index] ?? [], outcome));
      if (outcome.report.trim() !== '') {
        console.error(capReportLines(outcome.report));
      }
    });
    if (failedCount > 0) {
      console.error(
        `html-validate: ${failedCount} of ${batches.length} batch(es) failed over ${pagePaths.length} page(s)`,
      );
      process.exitCode = 1;
      return;
    }
    console.error(`html-validate: ${pagePaths.length} page(s) pass`);
  });
}
