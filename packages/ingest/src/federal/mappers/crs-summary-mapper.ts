/**
 * CRS summaries → `summaries` drafts (`generator = 'crs'`): whitelisted HTML → Markdown, and each
 * summary attached to the bill version nearest its action date. Pure.
 */
import { sha256Hex } from '@just-us/shared';
import type { BillSummaryItem } from '../congress-gov/schemas/bills.js';
import { utcMidnight } from '../eastern-time.js';
import type { BillVersionDraft } from './records.js';

/** `summaries.structured` of a CRS row. */
export interface CrsSummaryStructured {
  readonly source: 'crs';
  readonly versionCode: string;
  readonly actionDate: string;
  readonly actionDesc: string;
  readonly updateDate: string;
}

/** One CRS summary ready for `reconcileCrsSummaries`. */
export interface CrsSummaryDraft {
  /** Which `bill_versions` row it attaches to. */
  readonly versionSourceKey: string;
  /** `actionDesc`, e.g. 'Introduced in House'. */
  readonly headline: string;
  readonly bodyMarkdown: string;
  readonly structured: CrsSummaryStructured;
  /** sha256 of the CRS HTML: the identity of a CRS row within its version. */
  readonly inputSha256: string;
  /** The CRS `updateDate`. */
  readonly generatedAt: Date;
  /** `${actionDate}|${updateDate}`: the highest rank per version is the current CRS row. */
  readonly rank: string;
}

/** Drafts that attach, and how many summaries have no version to attach to yet. */
export interface MappedCrsSummaries {
  readonly drafts: readonly CrsSummaryDraft[];
  readonly deferredCount: number;
}

const MS_PER_DAY = 86_400_000;

function daysBetween(left: string, right: string): number {
  return Math.abs(utcMidnight(left).getTime() - utcMidnight(right).getTime()) / MS_PER_DAY;
}

/**
 * The version nearest the summary's action date (ties → the later sequence), which tolerates GPO
 * publication lag in both directions. Undated versions are used only when no version has a date
 * (then the last by sequence). No versions → undefined (the summary is deferred).
 */
export function attachSummaryToVersion(
  summary: Pick<BillSummaryItem, 'actionDate'>,
  versions: readonly BillVersionDraft[],
): string | undefined {
  const bySequence = versions.toSorted((left, right) => left.sequence - right.sequence);
  const dated = bySequence.filter(
    (version): version is BillVersionDraft & { readonly publishedOn: string } =>
      version.publishedOn !== null,
  );
  if (dated.length === 0) {
    return bySequence.at(-1)?.sourceKey;
  }
  const nearest = dated.reduce((best, candidate) =>
    daysBetween(candidate.publishedOn, summary.actionDate) <=
    daysBetween(best.publishedOn, summary.actionDate)
      ? candidate
      : best,
  );
  return nearest.sourceKey;
}

/** Maps a bill's summaries; those with no version to attach to are counted, not stored. */
export function mapCrsSummaries(
  summaries: readonly BillSummaryItem[],
  versions: readonly BillVersionDraft[],
): MappedCrsSummaries {
  const drafts: CrsSummaryDraft[] = [];
  let deferredCount = 0;
  for (const summary of summaries) {
    const versionSourceKey = attachSummaryToVersion(summary, versions);
    if (versionSourceKey === undefined) {
      deferredCount += 1;
      continue;
    }
    const updateDate = new Date(summary.updateDate).toISOString();
    drafts.push({
      versionSourceKey,
      headline: summary.actionDesc,
      bodyMarkdown: crsHtmlToMarkdown(summary.text),
      structured: {
        source: 'crs',
        versionCode: summary.versionCode,
        actionDate: summary.actionDate,
        actionDesc: summary.actionDesc,
        updateDate: summary.updateDate,
      },
      inputSha256: sha256Hex(new TextEncoder().encode(summary.text)),
      generatedAt: new Date(summary.updateDate),
      rank: `${summary.actionDate}|${updateDate}`,
    });
  }
  return { drafts, deferredCount };
}

const TAG_OR_TEXT = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|([^<]+)|(<)/g;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  sect: '§',
  para: '¶',
  bull: '•',
  middot: '·',
  deg: '°',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  copy: '©',
  reg: '®',
  trade: '™',
  eacute: 'é',
  egrave: 'è',
  aacute: 'á',
  oacute: 'ó',
  iacute: 'í',
  uacute: 'ú',
  ntilde: 'ñ',
  ouml: 'ö',
  uuml: 'ü',
  auml: 'ä',
};
const ENTITY = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g;
const MAX_CODE_POINT = 0x10ffff;
const HEXADECIMAL_RADIX = 16;
const DECIMAL_RADIX = 10;
const WHITESPACE_RUN = /\s+/g;
/** Characters that would start Markdown formatting or HTML if left in text. */
const MARKDOWN_SPECIAL = /[\\*_`[\]]/g;

function decodeEntities(text: string): string {
  return text.replace(ENTITY, (whole, name: string) => {
    if (name.startsWith('#')) {
      const isHex = name[1] === 'x' || name[1] === 'X';
      const codePoint = Number.parseInt(
        name.slice(isHex ? 2 : 1),
        isHex ? HEXADECIMAL_RADIX : DECIMAL_RADIX,
      );
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= MAX_CODE_POINT
        ? String.fromCodePoint(codePoint)
        : whole;
    }
    return Object.hasOwn(NAMED_ENTITIES, name) ? (NAMED_ENTITIES[name] ?? whole) : whole;
  });
}

/** Escapes text so it renders literally: HTML-significant characters as entities, Markdown ones with '\'. */
function escapeText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(MARKDOWN_SPECIAL, (character) => `\\${character}`);
}

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'table',
  'tr',
]);
const STRONG_TAGS = new Set(['strong', 'b']);
const EMPHASIS_TAGS = new Set(['em', 'i']);
const LIST_TAGS = new Set(['ul', 'ol']);

interface ListContext {
  readonly ordered: boolean;
  itemCount: number;
}

/**
 * Whitelisted CRS HTML → Markdown: p (and other blocks) → paragraphs, br → line break, strong/b →
 * `**`, em/i → `*`, ul/ol/li → lists; named and numeric entities decoded; every other tag dropped
 * with its text kept; unclosed tags tolerated ("HTML may not be valid"). Text is escaped, so the
 * output never contains raw HTML and M2 can render it safely. Empty emphasis is dropped.
 */
export function crsHtmlToMarkdown(html: string): string {
  const lines: string[] = [];
  let current = '';
  const lists: ListContext[] = [];
  const openInline: string[] = [];

  const flushLine = (): void => {
    const trimmed = current.replace(WHITESPACE_RUN, ' ').trim();
    if (trimmed !== '') {
      lines.push(trimmed);
    }
    current = '';
  };
  const blankLine = (): void => {
    flushLine();
    if (lines.length > 0 && lines.at(-1) !== '') {
      lines.push('');
    }
  };
  const closeInline = (marker: string): void => {
    const index = openInline.lastIndexOf(marker);
    if (index === -1) {
      return;
    }
    openInline.splice(index, 1);
    // An emphasis with nothing inside it (CRS emits `<strong></strong>`) is dropped entirely.
    if (current.trimEnd().endsWith(marker)) {
      const withoutMarker = current.trimEnd().slice(0, -marker.length);
      current =
        withoutMarker.endsWith(' ') || withoutMarker === '' ? withoutMarker : `${withoutMarker} `;
      return;
    }
    current = current.replace(/\s+$/, '');
    current += `${marker} `;
  };

  for (const match of html.matchAll(TAG_OR_TEXT)) {
    const [whole, tagName, text, strayLessThan] = match;
    if (text !== undefined) {
      current += escapeText(decodeEntities(text));
      continue;
    }
    if (strayLessThan !== undefined) {
      current += '&lt;';
      continue;
    }
    const name = (tagName ?? '').toLowerCase();
    const closing = whole.startsWith('</');
    if (BLOCK_TAGS.has(name)) {
      blankLine();
    } else if (name === 'br') {
      flushLine();
    } else if (STRONG_TAGS.has(name) || EMPHASIS_TAGS.has(name)) {
      const marker = STRONG_TAGS.has(name) ? '**' : '*';
      if (closing) {
        closeInline(marker);
      } else {
        openInline.push(marker);
        current += current === '' || current.endsWith(' ') ? marker : ` ${marker}`;
      }
    } else if (LIST_TAGS.has(name)) {
      blankLine();
      if (closing) {
        lists.pop();
      } else {
        lists.push({ ordered: name === 'ol', itemCount: 0 });
      }
    } else if (name === 'li' && !closing) {
      flushLine();
      const list = lists.at(-1);
      if (list === undefined) {
        current = '- ';
      } else {
        list.itemCount += 1;
        current = `${'  '.repeat(lists.length - 1)}${list.ordered ? `${list.itemCount}.` : '-'} `;
      }
    } else if (name === 'li') {
      flushLine();
    }
  }
  // Close anything left open so no stray marker leaks into the Markdown.
  for (const marker of openInline.toReversed()) {
    closeInline(marker);
  }
  flushLine();
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
