/**
 * `web-check` step: html-validate over every built page, through its own CLI and the package's
 * .htmlvalidate.json (so every rule, `long-title` included, applies exactly as before). The CLI
 * validates files one after another on one core; at full-site scale (6,372 pages) that took 82 to
 * 115 s, so the page list is cut into batches run a few CLI processes at a time. Every batch runs
 * to completion and every failing batch's report is printed.
 */
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listBuiltPagePaths, readBuiltSite } from './built-site.js';
import { runWebScript } from './run-web-script.js';

/** Pages per CLI run: amortises its start-up while keeping argument lists far below ARG_MAX. */
export const VALIDATION_BATCH_SIZE = 400;
/** CLI processes at once; each holds one page at a time, so memory stays flat. */
export const MAX_CONCURRENT_VALIDATIONS = 4;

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

export interface BatchOutcome {
  readonly exitCode: number;
  /** The CLI's report (stdout and stderr), empty when the batch passed silently. */
  readonly report: string;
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
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [HTML_VALIDATE_CLI, '--config', HTML_VALIDATE_CONFIG, ...pagePaths],
      { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (exitCode, signal) => {
      resolve({
        exitCode: exitCode ?? 1,
        report:
          signal === null
            ? Buffer.concat(chunks).toString('utf8')
            : `html-validate was killed by ${signal}\n`,
      });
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
    const batches = planValidationBatches(pagePaths);
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENT_VALIDATIONS, availableParallelism()));
    const outcomes = await runWithConcurrencyLimit(
      batches.map((batch) => () => validateBatch(directory, batch)),
      concurrency,
    );
    const failed = outcomes.filter((outcome) => outcome.exitCode !== 0);
    for (const outcome of failed) {
      console.error(outcome.report.trimEnd());
    }
    if (failed.length > 0) {
      console.error(
        `html-validate: ${failed.length} of ${batches.length} batch(es) failed over ${pagePaths.length} page(s)`,
      );
      process.exitCode = 1;
      return;
    }
    console.error(`html-validate: ${pagePaths.length} page(s) pass`);
  });
}
