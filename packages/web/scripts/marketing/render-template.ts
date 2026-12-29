/**
 * Turns one marketing template (M2-28) into review text (tokens filled, sources listed underneath)
 * or publish text (tokens filled, footnote marks removed). Pure: problems come back as data, so the
 * command can report every file's at once.
 */
import { err, ok, type Result } from '@just-us/shared';
import { formatCalendarDate } from '../../src/server/calendar-dates.js';
import { FOOTNOTE_MARK } from './checkable-text.js';
import { DIGEST_SOURCE_IDS } from './digest-answer.js';
import { displayFigures, type MarketingFigures } from './marketing-figures.js';
import {
  MARKETING_SOURCES,
  type MarketingSource,
  NO_CLAIM_MARK,
  QUOTE_MARK,
} from './marketing-sources.js';

export const RENDER_MODES = { review: 'review', publish: 'publish' } as const;
export type RenderMode = (typeof RENDER_MODES)[keyof typeof RENDER_MODES];

export type TemplateProblem =
  | { readonly kind: 'unknown-token'; readonly token: string }
  | { readonly kind: 'unknown-source'; readonly id: string }
  | { readonly kind: 'awaiting-card'; readonly id: string; readonly card: string }
  | { readonly kind: 'reading-not-publishable'; readonly reason: string }
  /** The text says something else about the digest sign-up than the site did at the reading. */
  | { readonly kind: 'digest-answer-untrue'; readonly isOpenOnSite: boolean }
  /** The template still holds `{{quote}}`: a person supplies the quote or deletes the paragraph. */
  | { readonly kind: 'quote-unfilled' }
  /** `[^quote]` in a template that carries no quotes. */
  | { readonly kind: 'quote-not-allowed' };

export interface RenderInput {
  readonly template: string;
  readonly figures: MarketingFigures;
  readonly contact: string;
  readonly mode: RenderMode;
  /** Today in Indiana time, YYYY-MM-DD. */
  readonly today: string;
  /** True for the press release only: it alone may use `[^quote]`. */
  readonly allowsQuotes?: boolean;
  /** The footnote registry; MARKETING_SOURCES unless a test passes its own. */
  readonly sources?: Readonly<Record<string, MarketingSource>>;
}

/** What `{{quote}}` reads as in review output, so nobody mistakes it for finished copy. */
export const QUOTE_PLACEHOLDER_TEXT =
  'QUOTE PLACEHOLDER: a quote from Dakota Lewallen goes here, or this paragraph is deleted.';

const TOKEN = /\{\{([^{}]*)\}\}/g;
const CONTACT_TOKEN = 'contact';
const QUOTE_TOKEN = 'quote';
const FIGURE_TOKEN_PREFIX = 'figures.';

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

function tokenValues(figures: MarketingFigures, contact: string): ReadonlyMap<string, string> {
  return new Map([
    [CONTACT_TOKEN, contact],
    [QUOTE_TOKEN, `**${QUOTE_PLACEHOLDER_TEXT}**`],
    ...Object.entries(displayFigures(figures)).map(([path, value]): [string, string] => [
      `${FIGURE_TOKEN_PREFIX}${path}`,
      value,
    ]),
  ]);
}

/** The template with every known token replaced; unknown tokens stay as typed. Pure. */
export function fillTokens(template: string, figures: MarketingFigures, contact: string): string {
  const values = tokenValues(figures, contact);
  return template.replace(TOKEN, (whole, token: string) => values.get(token) ?? whole);
}

/** Why the reading cannot be published today, or undefined when it can. */
function readingProblem(figures: MarketingFigures, today: string): string | undefined {
  const { environment, takenOn } = figures.reading;
  if (environment !== 'production') {
    const readFrom = environment === 'laptop-copy' ? 'a laptop copy' : environment;
    return `the figures were read from ${readFrom}; run figures.sql on the production instance`;
  }
  return takenOn === today
    ? undefined
    : `the figures were read on ${takenOn}, not today (${today}); run figures.sql again`;
}

function findProblems(
  input: RenderInput,
  sources: Readonly<Record<string, MarketingSource>>,
  sourceIds: readonly string[],
): readonly TemplateProblem[] {
  const tokens = unique([...input.template.matchAll(TOKEN)].map((match) => match[1] ?? ''));
  const known = tokenValues(input.figures, input.contact);
  const always: readonly TemplateProblem[] = [
    ...tokens
      .filter((token) => !known.has(token))
      .map((token) => ({ kind: 'unknown-token', token }) as const),
    ...sourceIds
      .filter((id) => id !== NO_CLAIM_MARK && id !== QUOTE_MARK && !Object.hasOwn(sources, id))
      .map((id) => ({ kind: 'unknown-source', id }) as const),
    ...(sourceIds.includes(QUOTE_MARK) && input.allowsQuotes !== true
      ? [{ kind: 'quote-not-allowed' } as const]
      : []),
  ];
  if (input.mode === RENDER_MODES.review) {
    return always;
  }
  const reason = readingProblem(input.figures, input.today);
  const isOpenOnSite = input.figures.reading.digestSignupOpen;
  const untrueDigestSource = isOpenOnSite ? DIGEST_SOURCE_IDS.closed : DIGEST_SOURCE_IDS.open;
  return [
    ...always,
    ...sourceIds.flatMap((id): readonly TemplateProblem[] => {
      const evidence = Object.hasOwn(sources, id) ? sources[id]?.evidence : undefined;
      return evidence?.kind === 'awaiting'
        ? [{ kind: 'awaiting-card', id, card: evidence.card }]
        : [];
    }),
    ...(sourceIds.includes(untrueDigestSource)
      ? [{ kind: 'digest-answer-untrue', isOpenOnSite } as const]
      : []),
    ...(tokens.includes(QUOTE_TOKEN) ? [{ kind: 'quote-unfilled' } as const] : []),
    ...(reason === undefined ? [] : [{ kind: 'reading-not-publishable', reason } as const]),
  ];
}

function describeEvidence(source: MarketingSource, figures: MarketingFigures): string {
  const { evidence } = source;
  switch (evidence.kind) {
    case 'methodology':
      return `Methodology page: "${evidence.quote}"`;
    case 'file':
      return `\`${evidence.path}\`: "${evidence.quote}"`;
    case 'figures':
      return `\`docs/marketing/figures.json\`, read on ${formatCalendarDate(figures.reading.takenOn)} (${figures.reading.environment}).`;
    case 'awaiting':
      return `NOT TRUE YET, awaiting ${evidence.card}: ${evidence.note}.`;
  }
}

function footnoteDefinition(
  id: string,
  source: MarketingSource | undefined,
  figures: MarketingFigures,
): string {
  if (id === QUOTE_MARK) {
    return `[^${id}]: The words of the person quoted.`;
  }
  return source === undefined
    ? `[^${id}]: This sentence states no fact.`
    : `[^${id}]: Fact base ${source.factBaseSection}. ${describeEvidence(source, figures)}`;
}

/** Pure. review: tokens filled, footnote definitions appended. publish: tokens filled, marks removed. */
export function renderTemplate(input: RenderInput): Result<string, readonly TemplateProblem[]> {
  const sources: Readonly<Record<string, MarketingSource>> = input.sources ?? MARKETING_SOURCES;
  const sourceIds = unique(
    [...input.template.matchAll(FOOTNOTE_MARK)].map((match) => match[1] ?? ''),
  );
  const problems = findProblems(input, sources, sourceIds);
  if (problems.length > 0) {
    return err(problems);
  }
  const filled = fillTokens(input.template, input.figures, input.contact).trimEnd();
  if (input.mode === RENDER_MODES.publish) {
    return ok(`${filled.replace(FOOTNOTE_MARK, '')}\n`);
  }
  const definitions = sourceIds.map((id) => footnoteDefinition(id, sources[id], input.figures));
  return ok(`${[filled, ...definitions].join('\n\n')}\n`);
}

/** One line for the command's error report. Pure. */
export function describeTemplateProblem(problem: TemplateProblem): string {
  switch (problem.kind) {
    case 'unknown-token':
      return `unknown token {{${problem.token}}}`;
    case 'unknown-source':
      return `unknown source [^${problem.id}]; add it to marketing-sources.ts`;
    case 'awaiting-card':
      return `[^${problem.id}] awaits ${problem.card}; pin its final wording in marketing-sources.ts`;
    case 'reading-not-publishable':
      return problem.reason;
    case 'digest-answer-untrue':
      return problem.isOpenOnSite
        ? 'the text says the email digest is not available, but the site offered it at the reading; set DIGEST_SIGNUP_OPEN=true'
        : 'the text offers the email digest, but its sign-up was closed on the site at the reading; unset DIGEST_SIGNUP_OPEN';
    case 'quote-not-allowed':
      return '[^quote] is for the press release only';
    case 'quote-unfilled':
      return 'the {{quote}} placeholder is unfilled; replace it with the quote or delete its paragraph';
  }
}
