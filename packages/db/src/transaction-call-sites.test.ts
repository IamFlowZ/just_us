/**
 * M2-18 U4 convention: every transaction goes through `withTransaction` (`with-transaction.ts`), so
 * a lost connection always surfaces the body's error instead of Drizzle's "Failed query: rollback".
 * Scans every TypeScript file under packages/<name>/src, tests included, with comments stripped.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PACKAGES_ROOT = fileURLToPath(new URL('../../', import.meta.url));
/** The one file allowed to call Drizzle's `transaction()`. */
const WRAPPER_FILE = 'db/src/with-transaction.ts';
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

function sourceFiles(): ReadonlyArray<string> {
  return readdirSync(PACKAGES_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const sourceRoot = join(PACKAGES_ROOT, entry.name, 'src');
      try {
        return readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })
          .filter((path) => path.endsWith('.ts') && !path.includes('node_modules'))
          .map((path) => join(sourceRoot, path));
      } catch {
        // A package without a src directory has nothing to scan.
        return [];
      }
    });
}

describe('transactions go through withTransaction (M2-18 U4)', () => {
  it('finds the source tree (guards against a scan that silently matches nothing)', () => {
    const files = sourceFiles().map((path) => relative(PACKAGES_ROOT, path));
    expect(files).toContain(WRAPPER_FILE);
    expect(files.some((path) => path.startsWith('ingest/src/'))).toBe(true);
    expect(files.some((path) => path.startsWith('web/src/'))).toBe(true);
  });

  it('no file outside with-transaction.ts and the allowlist calls the Drizzle transaction method directly', () => {
    const offenders = sourceFiles()
      .map((path) => relative(PACKAGES_ROOT, path))
      .filter((path) => path !== WRAPPER_FILE && ALLOWLIST[path] === undefined)
      .filter((path) =>
        DIRECT_TRANSACTION_CALL.test(
          withoutComments(readFileSync(join(PACKAGES_ROOT, path), 'utf8')),
        ),
      );
    expect(offenders, 'use withTransaction(executor, body[, config]) from @just-us/db').toEqual([]);
  });

  it('the wrapper itself still calls Drizzle (the scan pattern matches real calls)', () => {
    const wrapper = withoutComments(readFileSync(join(PACKAGES_ROOT, WRAPPER_FILE), 'utf8'));
    expect(DIRECT_TRANSACTION_CALL.test(wrapper)).toBe(true);
  });
});
