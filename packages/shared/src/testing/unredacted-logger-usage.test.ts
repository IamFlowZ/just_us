import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Convention scan (M1-11): `createUnredactedLogger` bypasses the redaction safety net, so only test
 * files (`*.test.ts`) and files under a `src/testing/` directory may name it. Production code always
 * logs through `createLogger`.
 */

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PACKAGES_DIRECTORY = join(REPOSITORY_ROOT, 'packages');
const SOURCE_EXTENSIONS = ['.ts', '.mts', '.vue', '.astro'] as const;
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', '.astro', 'fixtures']);
const HELPER_NAME = 'createUnredactedLogger';

/** Every source file under `directory`, skipping build output and dependencies. */
function sourceFilesUnder(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourceFilesUnder(path);
    }
    return SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension)) ? [path] : [];
  });
}

/** Whether a file may name the helper: a test, or a file in a `src/testing/` directory. */
function mayNameHelper(path: string): boolean {
  const relativePath = relative(PACKAGES_DIRECTORY, path).split(sep).join('/');
  return /\.test\.ts$/.test(relativePath) || /\/src\/(?:.*\/)?testing\//.test(relativePath);
}

describe('createUnredactedLogger usage', () => {
  it('is named only in test files and src/testing/ directories', () => {
    const files = sourceFilesUnder(PACKAGES_DIRECTORY);
    expect(files.length).toBeGreaterThan(100);
    const offenders = files
      .filter((path) => !mayNameHelper(path))
      .filter((path) => readFileSync(path, 'utf8').includes(HELPER_NAME))
      .map((path) => relative(REPOSITORY_ROOT, path));
    expect(offenders).toEqual([]);
  });

  it('allows the places it is meant for and nothing else', () => {
    expect(
      mayNameHelper(join(PACKAGES_DIRECTORY, 'geo/src/testing/lookup-command-harness.ts')),
    ).toBe(true);
    expect(
      mayNameHelper(join(PACKAGES_DIRECTORY, 'geo/src/command/run-lookup-command.test.ts')),
    ).toBe(true);
    expect(mayNameHelper(join(PACKAGES_DIRECTORY, 'geo/src/cli.ts'))).toBe(false);
    expect(mayNameHelper(join(PACKAGES_DIRECTORY, 'shared/src/logging/create-logger.ts'))).toBe(
      false,
    );
  });
});
