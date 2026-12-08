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
 *
 * M1-09 A7e narrowed the method-call rule: `.delete(` on a `Map` or `Set` declared in the same file
 * is a collection operation, not a hard delete, so it is allowed. Every other receiver, a closing
 * parenthesis or bracket included (`(transaction as Database).delete(…)`), still fails.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const LOADERS_DIRECTORY = fileURLToPath(new URL('.', import.meta.url));
const THIS_FILE_NAME = basename(fileURLToPath(import.meta.url));

/** The SQL keyword and the method name the guard forbids, joined only at run time (see file header). */
const FORBIDDEN_SQL_VERB = ['del', 'ete'].join('');
/** A `<verb> … from` SQL clause, in code or in strings, any case. */
const FORBIDDEN_SQL_CLAUSE = new RegExp(`${FORBIDDEN_SQL_VERB}\\s+from`, 'i');
/** The `delete` operator or a bare function of that name called with parentheses: `<verb> (x)`. */
const FORBIDDEN_OPERATOR_CALL = new RegExp(`(?<![\\w$.])${FORBIDDEN_SQL_VERB}\\s*\\(`);
/** A method call `.<verb>(`, with optional whitespace (also across lines) around the dot. */
const METHOD_CALL = new RegExp(`\\.\\s*${FORBIDDEN_SQL_VERB}\\s*\\(`, 'g');
/** The identifier that ends right before a method call's dot (after optional whitespace). */
const RECEIVER_BEFORE_DOT = /([A-Za-z_$][\w$]*)\s*$/;
/** Collections whose `.<verb>(` removes an entry from memory, not a row. */
const COLLECTION_CONSTRUCTORS = '(?:Map|Set|WeakMap|WeakSet)';
const COLLECTION_ANNOTATIONS = '(?:Readonly)?(?:Map|Set)<';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when `code` declares `name` as a collection: `const|let name … = new Map|Set|WeakMap|WeakSet`
 * or a `name: (Readonly)?(Map|Set)<…>` annotation (a parameter or a property).
 */
function isDeclaredCollection(code: string, name: string): boolean {
  const escapedName = escapeRegExp(name);
  const constructed = new RegExp(
    `\\b(?:const|let)\\s+${escapedName}\\b[^=;]*=\\s*new\\s+${COLLECTION_CONSTRUCTORS}\\b`,
  );
  const annotated = new RegExp(`(?<![\\w$])${escapedName}\\s*:\\s*${COLLECTION_ANNOTATIONS}`);
  return constructed.test(code) || annotated.test(code);
}

/**
 * Every hard-removal form in `code` (comments already removed), described for the failure message:
 * a `<verb> … from` SQL clause, a `<verb> (…)` operator call, and a `.<verb>(` method call on
 * anything but a `Map` or `Set` declared in the same file. Empty when the code is clean.
 */
function findForbiddenRemovals(code: string): ReadonlyArray<string> {
  const clause = FORBIDDEN_SQL_CLAUSE.exec(code);
  const operatorCall = FORBIDDEN_OPERATOR_CALL.exec(code);
  const methodCalls = [...code.matchAll(METHOD_CALL)].flatMap((match) => {
    const receiver = RECEIVER_BEFORE_DOT.exec(code.slice(0, match.index))?.[1];
    if (receiver !== undefined && isDeclaredCollection(code, receiver)) {
      return [];
    }
    return [`a .${FORBIDDEN_SQL_VERB}( call on ${receiver ?? 'an expression'}`];
  });
  return [
    ...(clause === null ? [] : [`a SQL clause: ${clause[0]}`]),
    ...(operatorCall === null ? [] : [`an operator call: ${operatorCall[0]}`]),
    ...methodCalls,
  ];
}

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

describe('convention guard: no DELETE in packages/db/src/loaders (CLAUDE.md "Deletion"; M1-10 AC 2; M1-09 A7e)', () => {
  const fileNames = listLoaderSourceFileNames();

  it('scanned more than a handful of files (a sanity check on the scan itself)', () => {
    // Guards against a directory move or an empty glob silently making every case below vacuous.
    expect(fileNames.length).toBeGreaterThan(10);
  });

  // The design's review check (docs/design/M1-10-soft-deletes.md §8.5), narrowed by M1-09 A7e: no
  // SQL clause, no operator call, and no method call on anything but a same-file Map or Set.
  it.each(fileNames)('%s: no hard removal outside a comment', (fileName) => {
    expect(findForbiddenRemovals(readLoaderSourceWithoutComments(fileName))).toEqual([]);
  });
});

describe('the convention scanner (M1-09 A7e)', () => {
  const verb = FORBIDDEN_SQL_VERB;

  it.each([
    ['a method call on an executor', `executor.${verb}(table)`],
    ['a method call split across lines', `transaction\n  .${verb}(votes)`],
    ['a SQL clause in a tagged template', `sql\`${verb.toUpperCase()} FROM votes\``],
    ['a method call on a parenthesized cast', `(transaction as Database).${verb}(votes)`],
    ['a method call on an indexed element', `handles[0].${verb}(votes)`],
    ['the operator with parentheses', `${verb} (row.key)`],
    [
      'a method call on another receiver, beside a Set of another name',
      `const seen = new Set<string>();\nexecutor.${verb}(votes);`,
    ],
  ])('flags %s', (_label, code) => {
    expect(findForbiddenRemovals(code)).not.toEqual([]);
  });

  it.each([
    [
      'a Set declared with const in the same file',
      `const seen = new Set<string>();\nseen.${verb}(key);`,
    ],
    [
      'a Map parameter',
      `function forget(byKey: Map<string, number>, k: string): void {\n  byKey.${verb}(k);\n}`,
    ],
    ['a Map declared with let', `let pending = new Map();\npending\n  .${verb}(k);`],
  ])('allows %s', (_label, code) => {
    expect(findForbiddenRemovals(code)).toEqual([]);
  });
});
