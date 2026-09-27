/**
 * M1-10 acceptance (independent of the implementer's tests): CLAUDE.md's "Deletion" convention and
 * the card's acceptance criterion "No DELETE statement remains in the loaders" are enforced here as
 * an automated guard over the loader source tree, so a future change that reintroduces a hard
 * removal fails `just check` instead of relying on a human re-running a grep.
 *
 * Derived from two independent sources of truth:
 * - The card (kanban/cards/M1-10-soft-deletes.md): "No DELETE statement remains in the loaders."
 * - The design's own review check (docs/design/M1-10-soft-deletes.md §8.5): a case-insensitive
 *   search for a SQL removal or a ".<removal call>(" over packages/db/src/loaders must print nothing.
 *
 * A textual scan can be fooled by a stray match inside a comment or a string, so this file removes
 * comments before scanning (comments are allowed to mention the convention in prose) but deliberately
 * keeps string and template-literal *contents* intact: a hard delete would most likely be written as
 * a raw SQL template (a tagged `sql` string), and that text must still be caught. This file excludes
 * *itself* from the scan: it necessarily spells out the forbidden token to search for it, and that
 * token, kept whole, would otherwise trip its own guard.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const LOADERS_DIRECTORY = fileURLToPath(new URL('.', import.meta.url));
const THIS_FILE_NAME = basename(fileURLToPath(import.meta.url));

/** The SQL keyword and the method name the guard forbids, joined only at run time (see file header). */
const FORBIDDEN_SQL_VERB = ['del', 'ete'].join('');
const FORBIDDEN_METHOD_CALL = `.${FORBIDDEN_SQL_VERB}(`;
const FORBIDDEN_BARE_CALL = `${FORBIDDEN_SQL_VERB}(`;
const FORBIDDEN_SQL_CLAUSE = new RegExp(`${FORBIDDEN_SQL_VERB}\\s+from`, 'i');

/**
 * Removes `//` and block comments from TypeScript source while leaving string and template literal
 * contents untouched (so a `//` inside a URL string, or SQL text inside a tagged template, is never
 * mistaken for a comment or silently discarded). Not a full parser: a hand-rolled scanner good enough
 * for this repository's source, which has no exotic lexical edge cases.
 */
function removeComments(source: string): string {
  let output = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '"' || char === "'" || char === '`') {
      const quote = char;
      output += char;
      index += 1;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\') {
          output += source.slice(index, index + 2);
          index += 2;
        } else {
          output += source[index];
          index += 1;
        }
      }
      if (index < source.length) {
        output += source[index];
        index += 1;
      }
      continue;
    }
    if (source.slice(index, index + 2) === '//') {
      const lineEnd = source.indexOf('\n', index);
      index = lineEnd === -1 ? source.length : lineEnd;
      continue;
    }
    if (source.slice(index, index + 2) === '/*') {
      const blockEnd = source.indexOf('*/', index + 2);
      index = blockEnd === -1 ? source.length : blockEnd + 2;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

/** Every loader source file except this guard itself (see file header for why it excludes itself). */
function listLoaderSourceFileNames(): ReadonlyArray<string> {
  return readdirSync(LOADERS_DIRECTORY).filter(
    (name) => name.endsWith('.ts') && name !== THIS_FILE_NAME,
  );
}

function readLoaderSourceWithoutComments(fileName: string): string {
  return removeComments(readFileSync(join(LOADERS_DIRECTORY, fileName), 'utf8'));
}

describe('convention guard: no DELETE in packages/db/src/loaders (CLAUDE.md "Deletion"; M1-10 AC 2)', () => {
  const fileNames = listLoaderSourceFileNames();

  it('scanned more than a handful of files (a sanity check on the scan itself)', () => {
    // Guards against a directory move or an empty glob silently making every case below vacuous.
    expect(fileNames.length).toBeGreaterThan(10);
  });

  // The card's own literal check: a plain-text search for the bare call must be empty.
  it.each(fileNames)('%s: no bare removal call outside a comment', (fileName) => {
    expect(readLoaderSourceWithoutComments(fileName)).not.toContain(FORBIDDEN_BARE_CALL);
  });

  // The design's stricter, case-insensitive review check (docs/design/M1-10-soft-deletes.md §8.5):
  // no ".<call>(" method call and no "<verb> from" SQL clause anywhere in the loaders.
  it.each(fileNames)('%s: no method-call or SQL-clause form, case-insensitive', (fileName) => {
    const codeAndStrings = readLoaderSourceWithoutComments(fileName).toLowerCase();
    expect(codeAndStrings).not.toContain(FORBIDDEN_METHOD_CALL);
    expect(codeAndStrings).not.toMatch(FORBIDDEN_SQL_CLAUSE);
  });
});
