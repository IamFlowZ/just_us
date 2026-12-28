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

/** Abbreviations whose full stop does not end a sentence, replaced before splitting. */
const ABBREVIATIONS = [['U.S.', 'US']] as const;

/** Sentences of plain text: split at . ! ? (optionally inside a closing quote) followed by space. */
export function sentencesOf(text: string): readonly string[] {
  const protectedText = ABBREVIATIONS.reduce(
    (current, [abbreviation, replacement]) => current.replaceAll(abbreviation, replacement),
    text,
  );
  return protectedText
    .split('\n')
    .flatMap((line) => line.split(/(?<=[.!?]["”]?)\s+/))
    .map((sentence) => sentence.trim())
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
