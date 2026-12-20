/**
 * The methodology copy as it will read once Dakota's facts land (M2-03 T8): every placeholder part
 * replaced by stand-in text, so the route's axe and structure tests also cover the page without
 * marks. Test-only; the stand-ins are not facts.
 */
import type {
  ContentBlock,
  InlinePart,
  MethodologySection,
} from '../server/methodology/methodology-content.js';
import type { MethodologyPlaceholderId } from '../server/methodology/methodology-placeholders.js';

/** The stand-in text for a filled placeholder. */
export function filledPlaceholderText(id: MethodologyPlaceholderId): string {
  return `Stand-in for ${id}`;
}

function fillParts(parts: readonly InlinePart[]): readonly InlinePart[] {
  return parts.map((part) =>
    typeof part !== 'string' && part.kind === 'placeholder' ? filledPlaceholderText(part.id) : part,
  );
}

function fillBlock(block: ContentBlock): ContentBlock {
  return block.kind === 'paragraph'
    ? { kind: 'paragraph', parts: fillParts(block.parts) }
    : { kind: 'list', items: block.items.map(fillParts) };
}

/** Pure: the sections with every placeholder part replaced by its stand-in text. */
export function fillMethodologyPlaceholders(
  sections: readonly MethodologySection[],
): readonly MethodologySection[] {
  return sections.map((section) => ({ ...section, blocks: section.blocks.map(fillBlock) }));
}
