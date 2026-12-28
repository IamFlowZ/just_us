import { describe, expect, it } from 'vitest';
import { parseRunbookDocument } from './runbook-document.js';

const EMPTY_DOCUMENT = {
  steps: [],
  quotes: [],
  routeCoverage: [],
  outcomeCoverage: [],
  recipeIds: [],
  checklistStepIds: [],
  resultsStepIds: [],
} as const;

function markdown(...lines: readonly string[]): string {
  return lines.join('\n');
}

const COMPLETE_STEP = [
  '### 2.3 A wrong ZIP code',
  '',
  '- **Do:** look up the address',
  '  with the wrong ZIP code.',
  '- **Expect:** the notice.',
  '- **Record:** pass or fail.',
  '- **Owner:** M2-09, M2-10',
] as const;

describe('steps', () => {
  it('reads the id, title, line and owners of a complete step', () => {
    expect(parseRunbookDocument(markdown('# Title', '', ...COMPLETE_STEP)).steps).toEqual([
      {
        id: '2.3',
        title: 'A wrong ZIP code',
        line: 3,
        ownerCardIds: ['M2-09', 'M2-10'],
        missingLabels: [],
      },
    ]);
  });

  it('reports labels that are absent or empty', () => {
    const document = parseRunbookDocument(
      markdown('### 1.1 Home', '- **Do:** open it.', '- **Expect:**', '- **Owner:** M2-04'),
    );
    expect(document.steps[0]?.missingLabels).toEqual(['Expect', 'Record']);
  });

  it('throws on a repeated label instead of overwriting it', () => {
    expect(() =>
      parseRunbookDocument(markdown('### 1.1 Home', '- **Do:** open it.', '- **Do:** close it.')),
    ).toThrow('runbook line 3: step 1.1 already has the label "Do"');
  });

  it('does not read labels past the next heading', () => {
    const document = parseRunbookDocument(
      markdown('### 1.1 Home', '- **Do:** open it.', '## Notes', '- **Record:** not a step.'),
    );
    expect(document.steps[0]?.missingLabels).toEqual(['Expect', 'Record', 'Owner']);
  });

  it('throws on a repeated step id, naming both lines', () => {
    expect(() => parseRunbookDocument(markdown('### 1.1 Home', '', '### 1.1 Again'))).toThrow(
      'runbook line 3: step 1.1 already exists on line 1',
    );
  });

  it.each(['## 1.1 Home', '### 1.1'])('throws on the malformed step heading "%s"', (heading) => {
    expect(() => parseRunbookDocument(markdown('', heading))).toThrow(
      'runbook line 2: write a step heading as',
    );
  });
});

describe('quotes', () => {
  it('reads two blocks in one step and joins a wrapped quote', () => {
    const document = parseRunbookDocument(
      markdown(
        ...COMPLETE_STEP,
        '',
        '```expect',
        'source: a/copy.ts',
        '- Your legislators',
        '- Check that this is',
        '  your address.',
        '```',
        '',
        '```expect',
        'source: b/page.astro',
        '- Home',
        '```',
      ),
    );
    expect(document.quotes).toEqual([
      { sourcePath: 'a/copy.ts', text: 'Your legislators', line: 11 },
      { sourcePath: 'a/copy.ts', text: 'Check that this is your address.', line: 12 },
      { sourcePath: 'b/page.astro', text: 'Home', line: 18 },
    ]);
  });

  it('ignores every other fence, also an example that contains an expect block', () => {
    const document = parseRunbookDocument(
      markdown(
        '```bash',
        '# 9.9 not a heading',
        '```',
        '````markdown',
        '### 9.8 Example',
        '```expect',
        'source: a/copy.ts',
        '- Example',
        '```',
        '````',
      ),
    );
    expect(document).toEqual(EMPTY_DOCUMENT);
  });

  it('accepts a partial quote of 12 characters, and a short whole one', () => {
    const document = parseRunbookDocument(
      markdown('```expect', 'source: a.ts', '- …We aim to re…', '- Home', '```'),
    );
    expect(document.quotes.map((quote) => quote.text)).toEqual(['…We aim to re…', 'Home']);
  });

  it('ignores other tilde fences, and closes a fence only with its own marker', () => {
    const document = parseRunbookDocument(
      markdown('~~~text', '```', '### 9.9 Not a step', '~~~', '### 1.1 Home'),
    );
    expect(document.steps.map((step) => step.id)).toEqual(['1.1']);
  });

  it.each([
    ['no source', ['```expect', '- Home', '```'], 'line 1: an expect block must start with'],
    ['an empty block', ['```expect', '```'], 'line 1: an expect block must start with'],
    ['no quotes', ['```expect', 'source: a.ts', '```'], 'line 1: this expect block has no quotes'],
    [
      'text before the first quote',
      ['```expect', 'source: a.ts', 'Home', '```'],
      'line 3: a quote must start with "- "',
    ],
    [
      'a second source',
      ['```expect', 'source: a.ts', '- Home', 'source: b.ts', '```'],
      'line 4: an expect block names one source',
    ],
    [
      'a quote that is only a placeholder',
      ['```expect', 'source: a.ts', '- <name>', '```'],
      'line 3: this quote has no words of its own',
    ],
    [
      'a partial quote of 11 characters',
      ['```expect', 'source: a.ts', '- …We aim to r…', '```'],
      'line 3: a quote with "…" needs at least 12 characters',
    ],
    [
      'a partial quote that is long only through its placeholder',
      ['```expect', 'source: a.ts', '- We aim <some long name>…', '```'],
      'line 3: a quote with "…" needs at least 12 characters',
    ],
    ['an unclosed fence', ['', '```expect', 'source: a.ts', '- Home'], 'line 2: this code fence'],
    ['an indented block', ['  ```expect', 'source: a.ts', '- Home', '```'], 'line 1: write an'],
    ['a tilde fence', ['~~~expect', 'source: a.ts', '- Home', '~~~'], 'line 1: write an'],
    ['a longer word', ['```expected', 'source: a.ts', '- Home', '```'], 'line 1: write an'],
    ['a second word', ['```expect ts', 'source: a.ts', '- Home', '```'], 'line 1: write an'],
    ['a mistyped info string', ['```Expect', 'source: a.ts', '- Home', '```'], 'line 1: write an'],
  ])('throws on %s', (_name, lines, message) => {
    expect(() => parseRunbookDocument(markdown(...lines))).toThrow(message);
  });
});

describe('coverage tables', () => {
  const HEADER = ['| Key | Steps | Recipes | Test files |', '|---|---|---|---|'] as const;

  it('reads routes and lookup outcomes, with a dash for nothing', () => {
    const document = parseRunbookDocument(
      markdown(
        '### Routes',
        '',
        ...HEADER,
        '| `legislators/[slug].astro` | 3.2, 3.3 | — | — |',
        '',
        '### Lookup outcomes',
        '',
        ...HEADER,
        '| `body-too-large` | — | B2 | `a/b.test.ts` |',
      ),
    );
    expect(document.routeCoverage).toEqual([
      {
        key: 'legislators/[slug].astro',
        stepIds: ['3.2', '3.3'],
        recipeIds: [],
        testFiles: [],
        line: 5,
      },
    ]);
    expect(document.outcomeCoverage).toEqual([
      {
        key: 'body-too-large',
        stepIds: [],
        recipeIds: ['B2'],
        testFiles: ['a/b.test.ts'],
        line: 11,
      },
    ]);
  });

  it.each([
    ['a missing cell', ['| `a` | 1.1 | — |'], 'line 4: a coverage row is'],
    ['a key without backticks', ['| a | 1.1 | — | — |'], 'line 4: a coverage row is'],
    ['a value in the wrong column', ['| `a` | B1 | — | — |'], 'line 4: "B1" is not valid'],
    ['an empty cell', ['| `a` | | — | — |'], 'line 4: "" is not valid'],
    [
      'a repeated key',
      ['| `a` | 1.1 | — | — |', '| `a` | 1.2 | — | — |'],
      'line 5: "a" already has a row on line 4',
    ],
  ])('throws on %s', (_name, rows, message) => {
    expect(() => parseRunbookDocument(markdown('### Routes', ...HEADER, ...rows))).toThrow(message);
  });
});

describe('recipes, checklist and results', () => {
  it('reads their ids in order', () => {
    const document = parseRunbookDocument(
      markdown(
        '## Phone checklist',
        '- [ ] 2.2 Look up the Statehouse',
        '- [ ] 1.1 Open the home page',
        '## Results template',
        '### Step results',
        '| Step | Result | Notes | Card |',
        '|---|---|---|---|',
        '| 0.1 | | | |',
        '| 0.2 | | | |',
        '### Accessibility grid',
        '| Step | K |',
        '|---|---|',
        '| 7.1 | |',
        '### B1 405',
      ),
    );
    expect(document.checklistStepIds).toEqual(['2.2', '1.1']);
    expect(document.resultsStepIds).toEqual(['0.1', '0.2']);
    expect(document.recipeIds).toEqual(['B1']);
  });

  it('throws on a checklist line or results row without a step id', () => {
    expect(() =>
      parseRunbookDocument(markdown('## Phone checklist', '- [ ] Open the home page')),
    ).toThrow('runbook line 2: write a checklist line as');
    expect(() => parseRunbookDocument(markdown('### Step results', '| Home | | | |'))).toThrow(
      'runbook line 2: a results row starts with a step id',
    );
  });
});
