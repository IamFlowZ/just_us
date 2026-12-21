/**
 * Reads the small Markdown subset the policy documents use (CLA.md, TRADEMARK-POLICY.md) as the
 * lines a reader sees, so a test can compare them with the page data (M2-03 fill). Supported:
 * HTML comments (dropped), `#`/`##` headings, `- ` list items, paragraphs (consecutive lines joined),
 * `[text](href)` links (read as their text), and `code` spans, which keep their backticks so a code
 * part and plain text never compare equal. Anything else (other heading levels, numbered lists,
 * emphasis of either kind, raw HTML) throws, so the canonical file cannot silently drift into a
 * shape this comparison misreads. Test-only; pure.
 */
import type { ContentBlock, InlinePart } from '../server/methodology/methodology-content.js';
import type { PolicyDocument } from '../server/methodology/policy-document.js';

export interface MarkdownPlainText {
  /** One line per heading, paragraph and list item, links read as text, code spans kept in backticks. */
  readonly lines: readonly string[];
  /** Every link target, in reading order. */
  readonly hrefs: readonly string[];
}

const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const CODE_SPAN = /`([^`]+)`/g;
const HEADING = /^(#{1,2}) (.+)$/;
const LIST_ITEM = /^- (.+)$/;
/** Markdown this reader does not handle: deeper headings, numbered lists, emphasis, quotes, raw tags. */
const UNSUPPORTED_LINE = /^(?:#{3,}|\d+\.\s|>|\*\s|\+\s)/;
/** Strong or single emphasis (`**x**`, `__x__`, `*x*`, `_x_`, not an intra-word `just_us`) and raw tags. */
const UNSUPPORTED_INLINE =
  /\*\*|__|(?:^|[^\w*])\*[^*\s][^*]*\*(?!\*)|(?:^|[^\w_])_[^_\s][^_]*_(?!\w)|<\/?[a-z][^>]*>/i;

/** Reads `markdown` into plain lines and link targets. Throws on unsupported Markdown. Pure. */
export function readMarkdownPlainText(markdown: string): MarkdownPlainText {
  const hrefs: string[] = [];
  const inline = (text: string): string => {
    const outsideCode = text.replace(CODE_SPAN, '');
    if (UNSUPPORTED_INLINE.test(outsideCode)) {
      throw new Error(`unsupported inline Markdown: ${text}`);
    }
    return text
      .replace(LINK, (_whole, linkText: string, href: string) => {
        hrefs.push(href);
        return linkText;
      })
      .replace(/\s+/g, ' ')
      .trim();
  };
  const lines = markdown
    .replace(HTML_COMMENT, '')
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '')
    .flatMap((block): readonly string[] => {
      const blockLines = block.split('\n').map((line) => line.trim());
      const first = blockLines[0] ?? '';
      if (UNSUPPORTED_LINE.test(first)) {
        throw new Error(`unsupported Markdown block: ${first}`);
      }
      const heading = HEADING.exec(first);
      if (heading !== null) {
        if (blockLines.length > 1) {
          throw new Error(`a heading must stand alone: ${first}`);
        }
        return [inline(heading[2] ?? '')];
      }
      if (LIST_ITEM.test(first)) {
        return blockLines.map((line) => {
          const item = LIST_ITEM.exec(line);
          if (item === null) {
            throw new Error(`a list block may hold only "- " items: ${line}`);
          }
          return inline(item[1] ?? '');
        });
      }
      return [inline(blockLines.join(' '))];
    });
  return { lines, hrefs };
}

/** One part as the Markdown reader reads it: text as is, a link as its text, code in backticks. */
function inlineAsMarkdownReads(part: InlinePart): string {
  if (typeof part === 'string') {
    return part;
  }
  return part.kind === 'link' ? part.text : `\`${part.text}\``;
}

function blockLinesAsMarkdownReads(block: ContentBlock): readonly string[] {
  const items = block.kind === 'paragraph' ? [block.parts] : block.items;
  return items
    .map((parts) => parts.map(inlineAsMarkdownReads).join('').replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '');
}

/**
 * The page data of a policy document as readMarkdownPlainText reads its canonical file: the title,
 * the intro, each heading and its blocks, code parts in backticks. Pure.
 */
export function policyDocumentAsMarkdownReads(document: PolicyDocument): readonly string[] {
  return [
    document.title,
    ...document.intro.flatMap(blockLinesAsMarkdownReads),
    ...document.sections.flatMap((section) => [
      section.heading,
      ...section.blocks.flatMap(blockLinesAsMarkdownReads),
    ]),
  ];
}
