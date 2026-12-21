/**
 * M2-18 U4 convention: every transaction goes through `withTransaction` (`with-transaction.ts`), so
 * a lost connection always surfaces the body's error instead of Drizzle's "Failed query: rollback".
 * Scans every .ts and .astro file under packages/<name>/src and tools/, tests included, with
 * comments stripped.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PACKAGES_DIRECTORY = 'packages';
const TOOLS_DIRECTORY = 'tools';
const SCANNED_EXTENSIONS = ['.ts', '.astro'] as const;
/** The one file allowed to call Drizzle's `transaction()`. */
const WRAPPER_FILE = 'packages/db/src/with-transaction.ts';
/** Built from parts so this file does not contain the text it forbids. */
const DIRECT_TRANSACTION_CALL = new RegExp(['\\.', 'transaction', '\\s*\\('].join(''));

/**
 * Files that may call `.transaction(` directly, each with the reason. Only tests that probe Drizzle's
 * own transaction behaviour belong here; none do today.
 */
const ALLOWLIST: Readonly<Record<string, string>> = {};

function withoutComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

function isMissingDirectory(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Scanned files under `directory` (repo-relative paths); a missing directory has none. */
function filesUnder(directory: string): ReadonlyArray<string> {
  try {
    return readdirSync(join(REPO_ROOT, directory), { recursive: true, encoding: 'utf8' })
      .filter(
        (path) =>
          SCANNED_EXTENSIONS.some((extension) => path.endsWith(extension)) &&
          !path.includes('node_modules'),
      )
      .map((path) => join(directory, path));
  } catch (error) {
    // Only a missing directory (a package without src/, a tree without tools/) is nothing to scan.
    if (isMissingDirectory(error)) {
      return [];
    }
    throw error;
  }
}

function sourceFiles(): ReadonlyArray<string> {
  const packages = readdirSync(join(REPO_ROOT, PACKAGES_DIRECTORY), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => filesUnder(join(PACKAGES_DIRECTORY, entry.name, 'src')));
  return [...packages, ...filesUnder(TOOLS_DIRECTORY)];
}

describe('transactions go through withTransaction (M2-18 U4)', () => {
  it('finds the source tree (guards against a scan that silently matches nothing)', () => {
    const files = sourceFiles();
    expect(files).toContain(WRAPPER_FILE);
    expect(files.some((path) => path.startsWith('packages/ingest/src/'))).toBe(true);
    expect(files.some((path) => path.startsWith('packages/web/src/'))).toBe(true);
  });

  it('no file outside with-transaction.ts and the allowlist calls the Drizzle transaction method directly', () => {
    const offenders = sourceFiles()
      .filter((path) => path !== WRAPPER_FILE && ALLOWLIST[path] === undefined)
      .filter((path) =>
        DIRECT_TRANSACTION_CALL.test(withoutComments(readFileSync(join(REPO_ROOT, path), 'utf8'))),
      );
    expect(offenders, 'use withTransaction(executor, body[, config]) from @just-us/db').toEqual([]);
  });

  it('scans .astro pages and tools/ too (M2-18 review)', () => {
    const files = sourceFiles();
    // Guarded so a copy of this test in a minimal tree (the planted-call test) still runs.
    if (existsSync(join(REPO_ROOT, 'packages/web/src/pages'))) {
      expect(files.some((path) => path.endsWith('.astro'))).toBe(true);
    }
    if (readdirSync(REPO_ROOT).includes(TOOLS_DIRECTORY)) {
      expect(files.some((path) => path.startsWith(`${TOOLS_DIRECTORY}/`))).toBe(true);
    }
  });

  it('the wrapper itself still calls Drizzle (the scan pattern matches real calls)', () => {
    const wrapper = withoutComments(readFileSync(join(REPO_ROOT, WRAPPER_FILE), 'utf8'));
    expect(DIRECT_TRANSACTION_CALL.test(wrapper)).toBe(true);
  });
});
