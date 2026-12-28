/**
 * The content model of the methodology page and its policy documents (M2-03 §3.3, amended at fill):
 * copy as data, so the plain-language, neutrality and privacy tests read the same text the pages
 * render. Builders and readers are pure.
 */
import { assertNever } from '@just-us/shared';

/**
 * An https URL, a site path, or a mailto address: the only hrefs the copy may hold (T5). `mailto:`
 * was added at fill for the corrections address (2026-12-21).
 */
export type MethodologyHref = `https://${string}` | `/${string}` | `mailto:${string}`;

export interface LinkPart {
  readonly kind: 'link';
  readonly text: string;
  readonly href: MethodologyHref;
}

/** Literal text a reader may type, such as a command or a line of a commit message; rendered as <code>. */
export interface CodePart {
  readonly kind: 'code';
  readonly text: string;
}

/** A bare string is plain text. */
export type InlinePart = string | LinkPart | CodePart;

export type ContentBlock =
  | { readonly kind: 'paragraph'; readonly parts: readonly InlinePart[] }
  | { readonly kind: 'list'; readonly items: readonly (readonly InlinePart[])[] };

export const METHODOLOGY_SECTION_IDS = [
  'what-this-site-shows',
  'summaries',
  'updates',
  'privacy',
  'email-digest',
  'accuracy',
  'open-source',
  'who-runs-this',
] as const;
export type MethodologySectionId = (typeof METHODOLOGY_SECTION_IDS)[number];

/** One headed section of a page: its h2, its heading id, and its blocks. */
export interface ContentSection<Id extends string = string> {
  /** The <section>'s heading id (and, on the methodology page, the "On this page" fragment). */
  readonly id: Id;
  readonly heading: string;
  readonly blocks: readonly ContentBlock[];
}

export type MethodologySection = ContentSection<MethodologySectionId>;

export function link(text: string, href: MethodologyHref): LinkPart {
  return { kind: 'link', text, href };
}

export function code(text: string): CodePart {
  return { kind: 'code', text };
}

export function paragraph(...parts: readonly InlinePart[]): ContentBlock {
  return { kind: 'paragraph', parts };
}

export function list(...items: readonly (readonly InlinePart[])[]): ContentBlock {
  return { kind: 'list', items };
}

/** The inline parts of a block in reading order (a list's items one after another). */
function blockParts(block: ContentBlock): readonly (readonly InlinePart[])[] {
  switch (block.kind) {
    case 'paragraph':
      return [block.parts];
    case 'list':
      return block.items;
    default:
      return assertNever(block);
  }
}

/** Every inline part of the blocks, in reading order. Pure. */
export function listBlockInlineParts(blocks: readonly ContentBlock[]): readonly InlinePart[] {
  return blocks.flatMap(blockParts).flat();
}

/** Every inline part of the sections, in reading order. Pure. */
export function listInlineParts(sections: readonly ContentSection[]): readonly InlinePart[] {
  return sections.flatMap((section) => listBlockInlineParts(section.blocks));
}

/** Every link part of the parts, in reading order. Pure. */
export function linksOf(parts: readonly InlinePart[]): readonly LinkPart[] {
  return parts.filter((part): part is LinkPart => typeof part !== 'string' && part.kind === 'link');
}

/** Every link part of the sections, in reading order. Pure. */
export function listLinks(sections: readonly ContentSection[]): readonly LinkPart[] {
  return linksOf(listInlineParts(sections));
}

/** The text a reader sees for one part. */
function inlinePlainText(part: InlinePart): string {
  if (typeof part === 'string') {
    return part;
  }
  switch (part.kind) {
    case 'link':
      return part.text;
    case 'code':
      return part.text;
    default:
      return assertNever(part);
  }
}

/** One line of text per paragraph or list item, whitespace collapsed. */
function partsPlainText(parts: readonly InlinePart[]): string {
  return parts.map(inlinePlainText).join('').replace(/\s+/g, ' ').trim();
}

/** The text of blocks, one line per paragraph or list item, empty lines dropped. Pure. */
export function blocksToPlainLines(blocks: readonly ContentBlock[]): readonly string[] {
  return blocks
    .flatMap(blockParts)
    .map(partsPlainText)
    .filter((line) => line !== '');
}

/** Headings and text the reader sees, one block per line. Pure; for the copy tests. */
export function toPlainText(sections: readonly ContentSection[]): string {
  return sections
    .flatMap((section) => [section.heading, ...blocksToPlainLines(section.blocks)])
    .filter((line) => line !== '')
    .join('\n');
}
