/**
 * Decides whether a source file still contains a sentence the acceptance runbook quotes (M2-27 §3.1).
 * A quote must be a whole text run (from a string quote, backtick, tag or template brace to the next
 * one), so a sentence that was lengthened no longer matches. Comments are removed first, because
 * several copy files repeat their sentences in doc comments. Test-only; pure.
 *
 * Limit: this proves the words are in the file, not that a page shows them. The page tests own that.
 */

const WHITESPACE_RUN = /\s+/g;
const ELLIPSIS = '…';
/** A value the page fills in, written `<date>` in a quote. */
const PLACEHOLDER = /<[a-z][a-z ]*>/;
/** The one `${…}` a placeholder stands for. */
const INTERPOLATION = '\\$\\{[^{}]*\\}';
const RUN_START = '(?:[\'"`>}]\\s?)';
const RUN_END = '(?:\\s?[\'"`<{])';

const CODE_FILE = /\.(?:ts|astro|vue)$/;
const BLOCK_COMMENT = /^[ \t]*\/\*[\s\S]*?\*\//gm;
const MARKUP_COMMENT = /^[ \t]*<!--[\s\S]*?-->/gm;
const LINE_COMMENT = /^[ \t]*\/\/.*$/gm;
const HASH_COMMENT = /^[ \t]*#.*$/gm;

const REGEXP_SPECIAL_CHARACTER = /[.*+?^${}()|[\]\\]/g;

function escapeForRegExp(text: string): string {
  return text.replace(REGEXP_SPECIAL_CHARACTER, '\\$&');
}

/** Drops whole-line comments: block, //, <!-- --> in .ts/.astro/.vue; # lines in any other file. Pure. */
export function removeWholeLineComments(source: string, sourcePath: string): string {
  if (!CODE_FILE.test(sourcePath)) {
    return source.replace(HASH_COMMENT, '');
  }
  return source.replace(BLOCK_COMMENT, '').replace(MARKUP_COMMENT, '').replace(LINE_COMMENT, '');
}

/**
 * True when `source` (comments removed) holds the quote: the whole text run, `<name>` for one
 * interpolation, and a leading or trailing `…` where the source's text goes on. Pure.
 */
export function sourceContainsQuote(source: string, quoteText: string): boolean {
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
  return new RegExp(wholePattern).test(source.replace(WHITESPACE_RUN, ' '));
}
