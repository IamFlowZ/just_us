/**
 * A total parser of exactly the Markdown subset our two writers emit into `summaries.body_markdown`
 * (M2-07 §4.5): `crsHtmlToMarkdown` (paragraphs, line breaks, `**strong**`, `*emphasis*`, `- ` and
 * `1. ` list items, backslash escapes, `&amp; &lt; &gt;`) and `escapeMarkdownText` (one escaped
 * paragraph). The result is a typed tree of text; templates render it by interpolation, so stored
 * text can never become markup. Pure, and it never throws.
 */

export type SummaryInline =
  /** Decoded: '\[' → '[', '&amp;' → '&'. Never HTML. */
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'strong'; readonly children: readonly SummaryInline[] }
  | { readonly kind: 'emphasis'; readonly children: readonly SummaryInline[] }
  | { readonly kind: 'lineBreak' };

export type SummaryBlock =
  | { readonly kind: 'paragraph'; readonly inlines: readonly SummaryInline[] }
  | {
      readonly kind: 'list';
      readonly ordered: boolean;
      readonly items: readonly (readonly SummaryInline[])[];
    };

export interface SummaryDocument {
  readonly blocks: readonly SummaryBlock[];
}

/** A list item line: optional indentation (nesting is flattened), a marker, whitespace, the text. */
const LIST_ITEM_LINE = /^\s*(-|\d+\.)\s+(.*)$/;
const ORDERED_MARKER = /^\d+\.$/;
const BLANK_LINE = /^\s*$/;
/** Characters `escapeMarkdownText` escapes with a backslash. */
const ESCAPABLE_CHARACTERS: ReadonlySet<string> = new Set(['\\', '*', '_', '`', '[', ']']);
/** The only entities `escapeMarkdownText` writes (it escapes '&' itself, so no other can occur). */
const DECODED_ENTITIES = [
  ['&amp;', '&'],
  ['&lt;', '<'],
  ['&gt;', '>'],
] as const;

type MarkerKind = 'strong' | 'emphasis';

type InlineToken =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'lineBreak' }
  | { readonly kind: 'marker'; readonly marker: MarkerKind };

/** Splits one paragraph's or item's text (lines joined by '\n') into text, breaks and markers. */
function tokenizeInlines(text: string): readonly InlineToken[] {
  const tokens: InlineToken[] = [];
  let pendingText = '';
  const flushText = (): void => {
    if (pendingText !== '') {
      tokens.push({ kind: 'text', text: pendingText });
      pendingText = '';
    }
  };
  let index = 0;
  while (index < text.length) {
    const character = text.charAt(index);
    const next = text.charAt(index + 1);
    if (character === '\\' && ESCAPABLE_CHARACTERS.has(next)) {
      pendingText += next;
      index += 2;
      continue;
    }
    if (character === '&') {
      const entity = DECODED_ENTITIES.find(([encoded]) => text.startsWith(encoded, index));
      if (entity !== undefined) {
        pendingText += entity[1];
        index += entity[0].length;
        continue;
      }
    }
    if (character === '*') {
      flushText();
      const isStrong = next === '*';
      tokens.push({ kind: 'marker', marker: isStrong ? 'strong' : 'emphasis' });
      index += isStrong ? 2 : 1;
      continue;
    }
    if (character === '\n') {
      flushText();
      tokens.push({ kind: 'lineBreak' });
      index += 1;
      continue;
    }
    pendingText += character;
    index += 1;
  }
  flushText();
  return tokens;
}

/** Appends an inline, merging adjacent text nodes. */
function appendInline(inlines: readonly SummaryInline[], inline: SummaryInline): SummaryInline[] {
  const last = inlines.at(-1);
  if (inline.kind === 'text' && last?.kind === 'text') {
    return [...inlines.slice(0, -1), { kind: 'text', text: last.text + inline.text }];
  }
  return [...inlines, inline];
}

/**
 * Builds inlines from tokens[start, end). A marker pairs with the next marker of the same kind in
 * range, and what lies between is parsed the same way; a marker with no partner is dropped (every
 * unescaped '*' is one our mapper wrote, so dropping it loses no words). The inside of a pair
 * cannot contain its own kind, so nesting is at most two deep.
 */
function buildInlines(
  tokens: readonly InlineToken[],
  start: number,
  end: number,
): readonly SummaryInline[] {
  let inlines: SummaryInline[] = [];
  let index = start;
  while (index < end) {
    const token = tokens[index];
    if (token === undefined) {
      break;
    }
    if (token.kind !== 'marker') {
      inlines = appendInline(inlines, token);
      index += 1;
      continue;
    }
    let partner = -1;
    for (let candidate = index + 1; candidate < end; candidate += 1) {
      const other = tokens[candidate];
      if (other?.kind === 'marker' && other.marker === token.marker) {
        partner = candidate;
        break;
      }
    }
    if (partner === -1) {
      index += 1;
      continue;
    }
    const children = buildInlines(tokens, index + 1, partner);
    if (children.length > 0) {
      inlines = [...inlines, { kind: token.marker, children }];
    }
    index = partner + 1;
  }
  return inlines;
}

function parseInlines(text: string): readonly SummaryInline[] {
  const tokens = tokenizeInlines(text);
  return buildInlines(tokens, 0, tokens.length);
}

/** Splits text into runs of non-blank lines (whitespace-only lines separate blocks). */
function splitBlocks(bodyMarkdown: string): readonly (readonly string[])[] {
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const line of bodyMarkdown.replaceAll('\r\n', '\n').split('\n')) {
    if (BLANK_LINE.test(line)) {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
      continue;
    }
    current.push(line.trim());
  }
  if (current.length > 0) {
    blocks.push(current);
  }
  return blocks;
}

/** One run of non-blank lines → paragraphs and lists, in order. */
function parseBlockLines(lines: readonly string[]): readonly SummaryBlock[] {
  const blocks: SummaryBlock[] = [];
  let paragraphLines: string[] = [];
  let listItems: (readonly SummaryInline[])[] = [];
  let listOrdered = false;
  const flushParagraph = (): void => {
    if (paragraphLines.length > 0) {
      const inlines = parseInlines(paragraphLines.join('\n'));
      if (inlines.length > 0) {
        blocks.push({ kind: 'paragraph', inlines });
      }
      paragraphLines = [];
    }
  };
  const flushList = (): void => {
    if (listItems.length > 0) {
      blocks.push({ kind: 'list', ordered: listOrdered, items: listItems });
      listItems = [];
    }
  };
  for (const line of lines) {
    const item = LIST_ITEM_LINE.exec(line);
    if (item === null) {
      flushList();
      paragraphLines.push(line);
      continue;
    }
    flushParagraph();
    const [, marker = '-', itemText = ''] = item;
    if (listItems.length === 0) {
      listOrdered = ORDERED_MARKER.test(marker);
    }
    const inlines = parseInlines(itemText);
    if (inlines.length > 0) {
      listItems.push(inlines);
    }
  }
  flushParagraph();
  flushList();
  return blocks;
}

/** Total (never throws) parser of the stored summary Markdown subset. Pure. */
export function parseSummaryMarkdown(bodyMarkdown: string): SummaryDocument {
  return { blocks: splitBlocks(bodyMarkdown).flatMap(parseBlockLines) };
}

function inlineText(inline: SummaryInline): string {
  switch (inline.kind) {
    case 'text':
      return inline.text;
    case 'lineBreak':
      return '\n';
    case 'strong':
    case 'emphasis':
      return inline.children.map(inlineText).join('');
  }
}

/**
 * The document's words with structure flattened: blocks and list items separated by '\n\n', line
 * breaks as '\n'. For tests and the copy guards; templates render the tree.
 */
export function summaryDocumentText(document: SummaryDocument): string {
  return document.blocks
    .flatMap((block) =>
      block.kind === 'paragraph'
        ? [block.inlines.map(inlineText).join('')]
        : block.items.map((item) => item.map(inlineText).join('')),
    )
    .join('\n\n');
}
