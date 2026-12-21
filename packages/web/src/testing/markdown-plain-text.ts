/**
 * Reads the small Markdown subset the policy documents use (CLA.md, TRADEMARK-POLICY.md) as the
 * lines a reader sees, so a test can compare them with the page data (M2-03 fill). Supported:
 * HTML comments (dropped), `#`/`##` headings, `- ` list items, paragraphs (consecutive lines joined),
 * `[text](href)` links, and `code` spans. Anything else (other heading levels, numbered lists,
 * emphasis, raw HTML) throws, so the canonical file cannot silently drift into a shape this
 * comparison misreads. Test-only; pure.
 */

export interface MarkdownPlainText {
  /** One line per heading, paragraph and list item, Markdown removed, whitespace collapsed. */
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
const UNSUPPORTED_INLINE = /\*\*|__|<\/?[a-z][^>]*>/i;

/** Reads `markdown` into plain lines and link targets. Throws on unsupported Markdown. Pure. */
export function readMarkdownPlainText(markdown: string): MarkdownPlainText {
  const hrefs: string[] = [];
  const inline = (text: string): string => {
    const withoutCode = text.replace(CODE_SPAN, (_whole, content: string) => content);
    const outsideCode = text.replace(CODE_SPAN, '');
    if (UNSUPPORTED_INLINE.test(outsideCode)) {
      throw new Error(`unsupported inline Markdown: ${text}`);
    }
    return withoutCode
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
