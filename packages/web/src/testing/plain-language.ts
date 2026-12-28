/**
 * The plain-language and neutrality checks the methodology page, its policy documents and the
 * marketing kit share (M2-03 T2, T3; M2-28): a sentence splitter, a word counter, the limits, and the banned word lists.
 * Test-only; pure.
 */

export const MAX_WORDS_PER_SENTENCE = 25;
export const MAX_MEAN_WORDS_PER_SENTENCE = 16;
export const BANNED_IDIOMS = [
  'on the record',
  'fall through the cracks',
  'at a glance',
  'in a nutshell',
] as const;
/** T3. "only", "just" and "still" are allowed here: "Indiana only" and the site name are descriptive. */
export const JUDGEMENT_WORDS =
  /\b(controversial|landmark|historic|radical|extreme|partisan|bipartisan|good|bad|great|terrible|best|worst|unfortunately|fortunately|should|must|unbiased|objective|trustworthy|trusted|conservative|liberal|progressive|corrupt)\b/i;
/**
 * The stricter list of the methodology page's adversarial test. The marketing kit (M2-28) applies it
 * together with JUDGEMENT_WORDS: each list has words the other lacks.
 */
export const STRICT_JUDGEMENT_WORDS =
  /\b(corrupt|radical|extreme|extremist|failed|failure|disastrous|shameful|heroic|good|bad|best|worst|wasteful|obstruct\w*|reckless|dangerous|socialist|fascist|woke|pro-?life|pro-?choice|anti-\w+|controversial|landmark|sweeping|bipartisan|partisan|liberal|conservative)\b/i;
/** British spellings public copy must not use (the site writes American English). */
export const BRITISH_SPELLINGS = /licence|labelled|organisation|organise|favour|colour|behaviour/i;

/** Sentence-ending punctuation, with any closing quotes or brackets, before white space. */
const SENTENCE_BREAK = /(?<=[.!?…][)\]"”’']*)\s+/;
/** A bill number's or month's abbreviation: a digit after it continues the sentence ("H.R. 1", "Jan. 5"). */
const ABBREVIATION_BEFORE_NUMBER =
  /(?:^|[^\p{L}\p{N}.])(?:(?:H|S)\.(?:(?:J|C)\.)?(?:[BR]\.)?|(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.)$/u;
const ENDS_WITH_US = /(?:^|[^\p{L}\p{N}.])U\.S\.$/u;
/**
 * What may follow "U.S." inside a sentence: a lowercase word (but not the site's name, which can open
 * a sentence) or a federal body or office. Anything else starts a new sentence, so a sentence that
 * ends in "U.S." never hides the end of its claim.
 */
const CONTINUES_AFTER_US =
  /^(?:(?!just us\b)\p{Ll}|(?:Senate|Senators?|House|Representatives?|Congress|Census|Capitol|Constitution|Supreme|Government|Department)\b)/u;

/** True when the full stop that ends `before` belongs to an abbreviation, not to the sentence. */
function isAbbreviationStop(before: string, after: string): boolean {
  return (
    (ABBREVIATION_BEFORE_NUMBER.test(before) && /^\d/.test(after)) ||
    (ENDS_WITH_US.test(before) && CONTINUES_AFTER_US.test(after))
  );
}

/** One line's sentences: the parts between breaks, rejoined where the break followed an abbreviation. */
function splitLine(line: string): readonly string[] {
  const sentences: string[] = [];
  for (const part of line.split(SENTENCE_BREAK)) {
    const previous = sentences.at(-1);
    if (previous !== undefined && isAbbreviationStop(previous, part)) {
      sentences[sentences.length - 1] = `${previous} ${part}`;
    } else {
      sentences.push(part);
    }
  }
  return sentences;
}

/**
 * Sentences of plain text: split at . ! ? … (optionally inside closing quotes or brackets) followed
 * by white space, but not after an abbreviation inside a sentence. "U.S." reads as "US".
 */
export function sentencesOf(text: string): readonly string[] {
  return text
    .split('\n')
    .flatMap(splitLine)
    .map((sentence) => sentence.replaceAll('U.S.', 'US').trim())
    .filter((sentence) => sentence !== '');
}

/** Words that carry a letter or digit (punctuation and dashes do not count). */
export function wordCount(sentence: string): number {
  return sentence.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

/** The sentences over MAX_WORDS_PER_SENTENCE, as "count: sentence" for a readable failure. */
export function sentencesOverLimit(text: string): readonly string[] {
  return sentencesOf(text)
    .filter((sentence) => wordCount(sentence) > MAX_WORDS_PER_SENTENCE)
    .map((sentence) => `${wordCount(sentence)}: ${sentence}`);
}

/** The mean words per sentence of the text. */
export function meanWordsPerSentence(text: string): number {
  const sentences = sentencesOf(text);
  return sentences.reduce((sum, sentence) => sum + wordCount(sentence), 0) / sentences.length;
}
