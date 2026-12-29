import { describe, expect, it } from 'vitest';
import type { MarketingFigures } from './marketing-figures.js';
import type { MarketingSource } from './marketing-sources.js';
import {
  describeTemplateProblem,
  fillTokens,
  QUOTE_PLACEHOLDER_TEXT,
  type RenderInput,
  renderTemplate,
} from './render-template.js';

const TODAY = '2027-01-05';
const FIGURES: MarketingFigures = {
  reading: { takenOn: TODAY, environment: 'production', digestSignupOpen: false },
  seats: { generalAssembly: 150, congress: 11 },
  counts: {
    bills: 3928,
    federalBills: 2993,
    indianaBills: 935,
    federalBillsWithSummary: 1304,
    indianaBillsWithSummary: 871,
    rollCallVotes: 2280,
  },
  dates: {
    launchMonth: '2027-01',
    sessionYear: '2027',
    sessionDeadline: '2027-04-29',
    federalVotesFrom: '2025-01-03',
    indianaVotesFrom: '2025-11-18',
  },
};
const SOURCES: Readonly<Record<string, MarketingSource>> = {
  page: { factBaseSection: '§2', evidence: { kind: 'methodology', quote: 'A page quote.' } },
  file: { factBaseSection: '§3', evidence: { kind: 'file', path: 'a.ts', quote: 'A file quote.' } },
  tally: { factBaseSection: '§6', evidence: { kind: 'figures' } },
  later: {
    factBaseSection: '§3',
    evidence: { kind: 'awaiting', card: 'M2-25', note: 'not merged' },
  },
};
const input = (template: string, overrides: Partial<RenderInput> = {}): RenderInput => ({
  template,
  figures: FIGURES,
  contact: 'corrections@example.org',
  mode: 'review',
  today: TODAY,
  sources: SOURCES,
  ...overrides,
});

describe('renderTemplate in review mode', () => {
  it('fills tokens, keeps marks and lists each used source once, in order of use', () => {
    const template =
      '{{figures.counts.bills}} bills.[^tally] Hi.[^no-claim] Email {{contact}}.[^page][^file] Again.[^page]\n';
    expect(renderTemplate(input(template))).toEqual({
      ok: true,
      value: [
        '3,928 bills.[^tally] Hi.[^no-claim] Email corrections@example.org.[^page][^file] Again.[^page]',
        '[^tally]: Fact base §6. `docs/marketing/figures.json`, read on January 5, 2027 (production).',
        '[^no-claim]: This sentence states no fact.',
        '[^page]: Fact base §2. Methodology page: "A page quote."',
        '[^file]: Fact base §3. `a.ts`: "A file quote."\n',
      ].join('\n\n'),
    });
  });

  it('passes an awaited source, a laptop reading and an unfilled quote, all visibly marked', () => {
    const figures: MarketingFigures = {
      ...FIGURES,
      reading: { takenOn: '2026-12-21', environment: 'laptop-copy', digestSignupOpen: false },
    };
    const rendered = renderTemplate(input('{{quote}}[^no-claim]\n\nSoon.[^later]', { figures }));
    expect(rendered).toMatchObject({ ok: true });
    const text = rendered.ok ? rendered.value : '';
    expect(text).toContain(QUOTE_PLACEHOLDER_TEXT);
    expect(text).toContain('NOT TRUE YET, awaiting M2-25: not merged.');
  });

  it('reports unknown tokens and sources, inherited object keys included', () => {
    const template = '{{figures.counts.laws}} {{figures.reading.environment}}[^nope][^constructor]';
    expect(renderTemplate(input(template))).toEqual({
      ok: false,
      error: [
        { kind: 'unknown-token', token: 'figures.counts.laws' },
        { kind: 'unknown-token', token: 'figures.reading.environment' },
        { kind: 'unknown-source', id: 'nope' },
        { kind: 'unknown-source', id: 'constructor' },
      ],
    });
  });
});

describe('renderTemplate in publish mode', () => {
  it('fills tokens and removes every mark', () => {
    const template = 'Email {{contact}}.[^page][^file] Bye.[^no-claim]\n';
    expect(renderTemplate(input(template, { mode: 'publish' }))).toEqual({
      ok: true,
      value: 'Email corrections@example.org. Bye.\n',
    });
  });

  it('refuses an awaited source and an unfilled quote', () => {
    const template = '{{quote}}[^no-claim]\n\nSoon.[^later]';
    expect(renderTemplate(input(template, { mode: 'publish' }))).toEqual({
      ok: false,
      error: [{ kind: 'awaiting-card', id: 'later', card: 'M2-25' }, { kind: 'quote-unfilled' }],
    });
  });

  it.each([
    [
      'a laptop copy read today',
      { takenOn: TODAY, environment: 'laptop-copy', digestSignupOpen: false },
      /laptop copy/,
    ],
    [
      'a reading from yesterday',
      { takenOn: '2027-01-04', environment: 'production', digestSignupOpen: false },
      /2027-01-04/,
    ],
    [
      'a reading from tomorrow',
      { takenOn: '2027-01-06', environment: 'production', digestSignupOpen: false },
      /2027-01-06/,
    ],
    [
      'a staging reading from today',
      { takenOn: TODAY, environment: 'staging', digestSignupOpen: false },
      /staging/,
    ],
  ] as const)('refuses %s, even without a figure in the text', (_name, reading, reason) => {
    const rendered = renderTemplate(
      input('Text.[^page]', { mode: 'publish', figures: { ...FIGURES, reading } }),
    );
    expect(rendered).toEqual({
      ok: false,
      error: [{ kind: 'reading-not-publishable', reason: expect.stringMatching(reason) }],
    });
  });
});

describe('the quote mark', () => {
  const template = '“I made it.”[^quote]';

  it.each(['review', 'publish'] as const)(
    'is refused in %s unless the template may quote',
    (mode) => {
      expect(renderTemplate(input(template, { mode }))).toEqual({
        ok: false,
        error: [{ kind: 'quote-not-allowed' }],
      });
    },
  );

  it('is explained in review and removed on publish', () => {
    const review = renderTemplate(input(template, { allowsQuotes: true }));
    expect(review.ok && review.value).toContain('[^quote]: The words of the person quoted.');
    expect(renderTemplate(input(template, { allowsQuotes: true, mode: 'publish' }))).toEqual({
      ok: true,
      value: '“I made it.”\n',
    });
  });
});

describe('fillTokens', () => {
  it('leaves an unknown token as typed', () => {
    expect(fillTokens('{{x}} {{contact}}', FIGURES, 'me')).toBe('{{x}} me');
  });
});

describe('describeTemplateProblem', () => {
  it('names what to fix for every kind', () => {
    expect(describeTemplateProblem({ kind: 'unknown-token', token: 'x' })).toContain('{{x}}');
    expect(describeTemplateProblem({ kind: 'unknown-source', id: 'x' })).toContain('[^x]');
    expect(describeTemplateProblem({ kind: 'awaiting-card', id: 'x', card: 'M2-29' })).toContain(
      'M2-29',
    );
    expect(describeTemplateProblem({ kind: 'reading-not-publishable', reason: 'old' })).toBe('old');
    expect(describeTemplateProblem({ kind: 'quote-not-allowed' })).toContain('press release');
    expect(describeTemplateProblem({ kind: 'quote-unfilled' })).toContain('{{quote}}');
  });
});
