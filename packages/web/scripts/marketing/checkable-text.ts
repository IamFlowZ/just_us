/**
 * Reads a marketing template (M2-28), tokens already filled, as the sentences and lines the
 * plain-language, footnote and claim checks work on. Supported Markdown: `#` to `###` headings,
 * `- ` lists, paragraphs, `[text](https://…)` links, `**strong**`, pipe tables and `[^id]` footnote
 * marks. Anything else throws, so a template cannot take a shape the checks misread. Pure.
 *
 * Separate from readMarkdownPlainText on purpose: that reader guards two legal documents, and its
 * narrower subset stays as it is.
 */
import { MarketingKitInvalidError } from '../../src/server/errors.js';
import { sentencesOf } from '../../src/testing/plain-language.js';

export interface CheckableSentence {
  /** Plain text: no marks, links read as their text. */
  readonly text: string;
  readonly sourceIds: readonly string[];
}

export interface CheckableText {
  /** Paragraph and list-item sentences. Feeds the length, mean and footnote checks. */
  readonly sentences: readonly CheckableSentence[];
  /** Every line a reader sees, headings and table cells included. Feeds the word and claim checks. */
  readonly allLines: readonly string[];
}

/** One footnote mark: `[^summaries]`. The first group is the source id. */
export const FOOTNOTE_MARK = /\[\^([a-z0-9-]+)\]/g;

const HEADING = /^#{1,3} (.+)$/;
const LIST_ITEM = /^- (.+)$/;
const TABLE_ROW = /^\|(.+)\|$/;
const TABLE_DIVIDER = /^\|(?: ?:?-+:? ?\|)+$/;
const LINK = /(?<!!)\[([^\][^]+)\]\(https:\/\/[^)\s]+\)/g;
const STRONG = /\*\*([^*]+)\*\*/g;
/** Closing punctuation (inside an optional quote) with the marks that follow it. */
const PUNCTUATION_THEN_MARKS = /([.!?]["”]?)((?:\[\^[a-z0-9-]+\])+)/g;
/** Block Markdown outside the subset: deeper headings, other lists, quotes, fences, rules, half tables. */
const UNSUPPORTED_LINE = /^(?:#|\d+[.)]\s|>|[*+]\s|-(?:\s|$)|```|~~~|(?:[-*_]\s*){3,}$|=+$|\|)/;
/** What is left of inline Markdown outside the subset once links, strong text and marks are read. */
const UNSUPPORTED_INLINE =
  /[*`[\]]|\{\{|(?:^|[^\w])_[^_\s][^_]*_(?!\w)|__|~~|<\/?[a-z!][^>]*>|<!--|<https?:/i;

function unsupported(line: string): MarketingKitInvalidError {
  return new MarketingKitInvalidError([`unsupported Markdown: ${line}`]);
}

/** The text with links and strong read as their words; footnote marks stay. Throws on other inline Markdown. */
function readInline(text: string): string {
  const read = text.replace(LINK, '$1').replace(STRONG, '$1').replace(/\s+/g, ' ').trim();
  if (UNSUPPORTED_INLINE.test(read.replace(FOOTNOTE_MARK, ''))) {
    throw unsupported(text);
  }
  return read;
}

function withoutMarks(text: string): string {
  return text.replace(FOOTNOTE_MARK, '').trim();
}

/** Splits prose into sentences, each with the ids of the marks that follow it. */
function readSentences(prose: string): readonly CheckableSentence[] {
  // sentencesOf splits at punctuation followed by a space, so `done.[^a] Next` moves its marks first.
  return sentencesOf(prose.replace(PUNCTUATION_THEN_MARKS, '$2$1')).map((sentence) => ({
    text: withoutMarks(sentence),
    sourceIds: [...sentence.matchAll(FOOTNOTE_MARK)].map((match) => match[1] ?? ''),
  }));
}

function proseText(lines: readonly string[]): CheckableText {
  const read = lines.map(readInline);
  return { sentences: read.flatMap(readSentences), allLines: read.map(withoutMarks) };
}

function readTable(lines: readonly string[]): CheckableText {
  const [header, divider, ...rows] = lines;
  if (header === undefined || divider === undefined || !TABLE_DIVIDER.test(divider)) {
    throw unsupported(lines[0] ?? '');
  }
  const cells = [header, ...rows].flatMap((line) => {
    const row = TABLE_ROW.exec(line);
    if (row === null) {
      throw unsupported(line);
    }
    return (row[1] ?? '').split('|').map((cell) => withoutMarks(readInline(cell)));
  });
  return { sentences: [], allLines: cells.filter((cell) => cell !== '') };
}

function readBlock(block: string): CheckableText {
  const lines = block.split('\n').map((line) => line.trimEnd());
  const first = lines[0] ?? '';
  const indented = lines.find((line) => /^\s/.test(line));
  if (indented !== undefined) {
    throw unsupported(indented);
  }
  const heading = HEADING.exec(first);
  if (heading !== null) {
    if (lines.length > 1) {
      throw unsupported(`${first} (a heading must stand alone)`);
    }
    return { sentences: [], allLines: [withoutMarks(readInline(heading[1] ?? ''))] };
  }
  if (TABLE_ROW.test(first)) {
    return readTable(lines);
  }
  if (LIST_ITEM.test(first)) {
    return proseText(
      lines.map((line) => {
        const item = LIST_ITEM.exec(line)?.[1];
        if (item === undefined || UNSUPPORTED_LINE.test(item)) {
          throw unsupported(line);
        }
        return item;
      }),
    );
  }
  const unsupportedLine = lines.find((line) => UNSUPPORTED_LINE.test(line));
  if (unsupportedLine !== undefined) {
    throw unsupported(unsupportedLine);
  }
  return proseText([lines.join(' ')]);
}

/** Pure. Input is a template after tokens are filled. Throws MarketingKitInvalidError on unsupported Markdown. */
export function toCheckableText(markdown: string): CheckableText {
  const blocks = markdown
    .replaceAll('\r\n', '\n')
    .split(/\n[ \t]*\n/)
    .map((block) => block.replace(/^\n+|\s+$/g, ''))
    .filter((block) => block !== '')
    .map(readBlock);
  return {
    sentences: blocks.flatMap(({ sentences }) => sentences),
    allLines: blocks.flatMap(({ allLines }) => allLines),
  };
}
