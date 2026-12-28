/**
 * Tester's acceptance checks for the user-journey runbook (M2-27): the privacy rules of the document,
 * the three refusal recipes, and attacks on the quotes it actually makes, run against the real source
 * files changed in memory.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isLineBasedSource,
  removeWholeLineComments,
  sourceContainsQuote,
} from './testing/quote-in-source.js';
import { parseRunbookDocument } from './testing/runbook-document.js';

const REPOSITORY_ROOT = new URL('../../../', import.meta.url);
const readRepositoryFile = (path: string): string =>
  readFileSync(new URL(path, REPOSITORY_ROOT), 'utf8');

const markdown = readRepositoryFile('docs/runbooks/user-journey-acceptance.md');
const runbook = parseRunbookDocument(markdown);

/** Public buildings and an invented street: the only addresses the document may hold. */
const PERMITTED_STREET_ADDRESSES = new Set([
  '200 W Washington St',
  '1 Capitol Square',
  '1 Nonexistent Fixture Way',
]);
const STREET_ADDRESS =
  /\b\d+ (?:[NSEW]\.? )?(?:[A-Z][a-z']+ ){1,3}(?:St|Street|Ave|Avenue|Rd|Road|Way|Square|Dr|Drive|Blvd|Lane|Ln|Ct|Court)\b/g;
const EMAIL_ADDRESS = /[\w.+-]+@[\w-]+\.[a-z]{2,}/i;

/** How many quotes pinned to `sourcePath` fail once `change` is applied to it. */
function failingQuotes(sourcePath: string, change: (source: string) => string): number {
  const original = readRepositoryFile(sourcePath);
  const changed = change(original);
  expect(changed, `the change must alter ${sourcePath}`).not.toBe(original);
  const source = removeWholeLineComments(changed, sourcePath);
  return runbook.quotes
    .filter((quote) => quote.sourcePath === sourcePath)
    .filter((quote) => !sourceContainsQuote(source, quote.text, isLineBasedSource(sourcePath)))
    .length;
}

describe('privacy of the runbook itself (M2-27)', () => {
  it('holds no street address but the public and invented test ones', () => {
    const found = [...markdown.matchAll(STREET_ADDRESS)].map(([address]) => address);
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((address) => !PERMITTED_STREET_ADDRESSES.has(address))).toEqual([]);
  });

  it('holds no e-mail address at all, in any case', () => {
    expect(EMAIL_ADDRESS.exec(markdown)?.[0]).toBeUndefined();
  });
});

describe('the refusal recipes (AC1)', () => {
  const appendix = markdown.split('## Appendix B')[1]?.split('## Appendix C')[0] ?? '';

  it.each([
    ['B1', '405'],
    ['B2', '413'],
    ['B3', '415'],
  ])('%s expects %s and sends no address', (recipeId, status) => {
    const recipe = appendix.split(`### ${recipeId} `)[1]?.split('\n### ')[0] ?? '';
    expect(recipe).toContain(status);
    const command = /```bash\n([\s\S]*?)```/.exec(recipe)?.[1] ?? '';
    expect(command).toContain('"$O/lookup/results"');
    expect(command).not.toMatch(/address=/);
  });
});

describe('quotes against changed sources (AC2)', () => {
  const caddyfile = 'deploy/caddy/Caddyfile';

  it.each([
    ['Referrer-Policy same-origin\n', 'Referrer-Policy same-origin-when-cross-origin\n'],
    ['X-Frame-Options DENY', 'X-Frame-Options SAMEORIGIN'],
    ['X-Content-Type-Options nosniff', '# X-Content-Type-Options nosniff'],
    ['Cross-Origin-Opener-Policy same-origin', 'Cross-Origin-Opener-Policy unsafe-none'],
  ])('notices a weakened security header: %s', (from, to) => {
    expect(failingQuotes(caddyfile, (source) => source.replace(from, to))).toBeGreaterThan(0);
  });

  const lookupCopy = 'packages/web/src/server/lookup/lookup-copy.ts';
  const sentence = 'This page only accepts the lookup form.';

  it.each([
    ['reworded', 'This page only takes the lookup form.'],
    ['extended inside the string', `${sentence} Really.`],
    ['recased', 'this page only accepts the lookup form.'],
    ['split across two template literals', 'This page only accepts ` + `the lookup form.'],
  ])('notices a sentence that was %s', (_name, replacement) => {
    expect(
      failingQuotes(lookupCopy, (source) => source.replace(sentence, () => replacement)),
    ).toBeGreaterThan(0);
  });
});
