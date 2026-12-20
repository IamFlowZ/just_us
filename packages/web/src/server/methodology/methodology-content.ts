/**
 * The methodology page's content model (M2-03 §3.3): copy as data, so the plain-language, neutrality
 * and privacy tests read the same text the page renders, and every placeholder is a typed id.
 * Builders and readers are pure.
 */
import { assertNever } from '@just-us/shared';
import type { MethodologyPlaceholderId } from './methodology-placeholders.js';

/** An https URL or a site path: the only hrefs the copy may hold (T5). */
export type MethodologyHref = `https://${string}` | `/${string}`;

export interface LinkPart {
  readonly kind: 'link';
  readonly text: string;
  readonly href: MethodologyHref;
}

export interface PlaceholderPart {
  readonly kind: 'placeholder';
  readonly id: MethodologyPlaceholderId;
}

/** A bare string is plain text. */
export type InlinePart = string | LinkPart | PlaceholderPart;

export type ContentBlock =
  | { readonly kind: 'paragraph'; readonly parts: readonly InlinePart[] }
  | { readonly kind: 'list'; readonly items: readonly (readonly InlinePart[])[] };

export const METHODOLOGY_SECTION_IDS = [
  'what-this-site-shows',
  'summaries',
  'updates',
  'privacy',
  'accuracy',
  'open-source',
  'who-runs-this',
] as const;
export type MethodologySectionId = (typeof METHODOLOGY_SECTION_IDS)[number];

export interface MethodologySection {
  /** The <section>'s heading id and the "On this page" fragment. */
  readonly id: MethodologySectionId;
  readonly heading: string;
  readonly blocks: readonly ContentBlock[];
}

export function link(text: string, href: MethodologyHref): LinkPart {
  return { kind: 'link', text, href };
}

export function placeholder(id: MethodologyPlaceholderId): PlaceholderPart {
  return { kind: 'placeholder', id };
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

/** Every inline part of the sections, in reading order. Pure. */
export function listInlineParts(sections: readonly MethodologySection[]): readonly InlinePart[] {
  return sections.flatMap((section) => section.blocks.flatMap(blockParts).flat());
}

/** Every link part of the sections, in reading order. Pure. */
export function listLinks(sections: readonly MethodologySection[]): readonly LinkPart[] {
  return listInlineParts(sections).filter(
    (part): part is LinkPart => typeof part !== 'string' && part.kind === 'link',
  );
}

/** Every placeholder id in reading order, duplicates kept. Pure. */
export function listPlaceholders(
  sections: readonly MethodologySection[],
): readonly MethodologyPlaceholderId[] {
  return listInlineParts(sections).flatMap((part) =>
    typeof part !== 'string' && part.kind === 'placeholder' ? [part.id] : [],
  );
}

/** The text a reader sees for one part; a placeholder contributes nothing. */
function inlinePlainText(part: InlinePart): string {
  if (typeof part === 'string') {
    return part;
  }
  switch (part.kind) {
    case 'link':
      return part.text;
    case 'placeholder':
      return '';
    default:
      return assertNever(part);
  }
}

/** One line of text per paragraph or list item, whitespace collapsed. */
function partsPlainText(parts: readonly InlinePart[]): string {
  return parts.map(inlinePlainText).join('').replace(/\s+/g, ' ').trim();
}

/** Headings and text the reader sees, placeholders left out, one block per line. Pure; for the copy tests. */
export function toPlainText(sections: readonly MethodologySection[]): string {
  return sections
    .flatMap((section) => [
      section.heading,
      ...section.blocks.flatMap(blockParts).map(partsPlainText),
    ])
    .filter((line) => line !== '')
    .join('\n');
}
