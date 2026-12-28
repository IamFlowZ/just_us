/**
 * Decides whether a source file still contains a sentence the acceptance runbook quotes (M2-27 §3.1).
 * A quote must be a whole text run (from a string quote, backtick, tag or template brace to the next
 * one), so a sentence that was lengthened no longer matches. Comments are removed first, because
 * several copy files repeat their sentences in doc comments. Test-only; pure.
 *
 * Two kinds of comment-like text stay in, on purpose. A `//` comment after code on the same line is
 * kept, because telling it from the `//` in 'https://…' needs a real parser. A `#` line in a .md file
 * is kept, because there it is a heading, which a runbook may want to quote.
 *
 * This reads text, not syntax, so three things are out of reach. A sentence lengthened by a neighbour
 * (`'…' + ' more'`, a second tag, a `{value}`) still matches. A quotation mark inside a sentence is told
 * from the end of a string by what stands next to it, so an inner quotation between two commas still
 * counts as a run. And a comment opener inside a string is taken for a comment, which can only make a
 * quote fail, never pass.
 *
 * Limit: this proves the words are in the file, not that a page shows them. The page tests own that.
 */

const WHITESPACE_RUN = /\s+/g;
const ELLIPSIS = '…';
/** A value the page fills in, written `<date>` in a quote. */
const PLACEHOLDER = /<[a-z][a-z ]*>/;
/** The one `${…}` a placeholder stands for. */
const INTERPOLATION = '\\$\\{[^{}]*\\}';
/**
 * A quotation mark that opens a string: code stands before it. An apostrophe (`Indiana's`) or an inner
 * quotation (`the "Data last updated" line`) follows a word instead.
 */
const OPENING_MARK = '(?<=(?:^|[(\\[{,:=?|&+>]|\\b(?:return|case))\\s?)[\'"`]';
/** A quotation mark that closes a string: code or the next attribute stands after it, not a word. */
const CLOSING_MARK = '[\'"`](?=\\s?(?:$|[,;:)\\]}?+>|&]|/>|(?:as const|satisfies)\\b|[\\w:@.-]+=))';
const RUN_START = `(?:(?:${OPENING_MARK}|[>}])\\s?)`;
const RUN_END = `(?:\\s?(?:${CLOSING_MARK}|[<{]))`;

const CODE_FILE = /\.(?:ts|astro|vue)$/;
const MARKDOWN_FILE = /\.md$/;
/** An Astro template comment. It becomes `{}`, so the text on either side stays two runs. */
const TEMPLATE_COMMENT = /\{\s*\/\*[\s\S]*?\*\/\s*\}/g;
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const MARKUP_COMMENT = /<!--[\s\S]*?-->/g;
const LINE_COMMENT = /^[ \t]*\/\/.*$/gm;
const HASH_COMMENT = /^[ \t]*#.*$/gm;

const REGEXP_SPECIAL_CHARACTER = /[.*+?^${}()|[\]\\]/g;

function escapeForRegExp(text: string): string {
  return text.replace(REGEXP_SPECIAL_CHARACTER, '\\$&');
}

/**
 * True for configuration files such as the Caddyfile, where one line is one setting, so a quote may
 * be a whole line without quotation marks. In code and Markdown a line can be part of a sentence.
 */
export function isLineBasedSource(sourcePath: string): boolean {
  return !CODE_FILE.test(sourcePath) && !MARKDOWN_FILE.test(sourcePath);
}

/**
 * Drops comments. In .ts/.astro/.vue: block, markup and template comments wherever they stand, and
 * whole-line // comments. In configuration files: whole # lines. A .md file is returned as it is. Pure.
 */
export function removeWholeLineComments(source: string, sourcePath: string): string {
  if (isLineBasedSource(sourcePath)) {
    return source.replace(HASH_COMMENT, '');
  }
  if (MARKDOWN_FILE.test(sourcePath)) {
    return source;
  }
  return source
    .replace(LINE_COMMENT, '')
    .replace(TEMPLATE_COMMENT, '{}')
    .replace(BLOCK_COMMENT, '')
    .replace(MARKUP_COMMENT, '');
}

/**
 * True when `source` (comments removed) holds the quote: the whole text run, `<name>` for one
 * interpolation, and a leading or trailing `…` where the source's text goes on. With `lineIsRun`
 * (isLineBasedSource) a whole line, or the quoted value after its first word, is a run too. Pure.
 */
export function sourceContainsQuote(source: string, quoteText: string, lineIsRun = false): boolean {
  const quote = quoteText.replace(WHITESPACE_RUN, ' ').trim();
  const continuesBefore = quote.startsWith(ELLIPSIS);
  const continuesAfter = quote.endsWith(ELLIPSIS);
  const words = quote
    .slice(continuesBefore ? ELLIPSIS.length : 0, continuesAfter ? -ELLIPSIS.length : undefined)
    .trim();
  if (words === '') {
    return false;
  }
  const pattern = words.split(PLACEHOLDER).map(escapeForRegExp).join(INTERPOLATION);
  const wholePattern = `${continuesBefore ? '' : RUN_START}${pattern}${continuesAfter ? '' : RUN_END}`;
  if (new RegExp(wholePattern).test(source.replace(WHITESPACE_RUN, ' '))) {
    return true;
  }
  const wholeLine = new RegExp(`^(?:${pattern}|\\S+ "${pattern}")$`);
  return (
    lineIsRun &&
    source.split('\n').some((line) => wholeLine.test(line.replace(WHITESPACE_RUN, ' ').trim()))
  );
}
