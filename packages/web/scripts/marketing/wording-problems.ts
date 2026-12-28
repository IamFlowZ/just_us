/**
 * The word and claim checks of the marketing kit (M2-28) as one pure function, so `--publish` runs
 * the same checks as the tests, over the exact text it is about to write.
 */
import {
  BANNED_IDIOMS,
  BRITISH_SPELLINGS,
  JUDGEMENT_WORDS,
  STRICT_JUDGEMENT_WORDS,
} from '../../src/testing/plain-language.js';
import type { CheckableText } from './checkable-text.js';
import { findForbiddenClaims } from './forbidden-claims.js';
import { QUOTE_MARK } from './marketing-sources.js';

const FIRST_PERSON = /\b(?:I|[Ww]e|[Oo]urs?|[Uu]s|[Mm]y|[Mm]ine|[Mm]e)\b/;

/** Judgement words, idioms, British spellings and forbidden claims, one line each. Pure. */
export function findWordingProblems({
  allLines,
}: Pick<CheckableText, 'allLines'>): readonly string[] {
  return allLines.flatMap((line) => {
    const words = [JUDGEMENT_WORDS, STRICT_JUDGEMENT_WORDS, BRITISH_SPELLINGS].flatMap(
      (pattern) => pattern.exec(line)?.[0] ?? [],
    );
    const idioms = BANNED_IDIOMS.filter((idiom) => line.toLowerCase().includes(idiom));
    return [
      ...[...new Set([...words, ...idioms])].map((word) => `banned word "${word}" in: ${line}`),
      ...findForbiddenClaims(line).map(
        ({ ruleId, sentence }) => `forbidden claim ${ruleId} in: ${sentence}`,
      ),
    ];
  });
}

/** The lines that speak in the first person, quoted sentences excepted. Pure. */
export function findFirstPersonLines({
  sentences,
  headingsAndCells,
}: CheckableText): readonly string[] {
  const projectSentences = sentences
    .filter(({ sourceIds }) => !sourceIds.includes(QUOTE_MARK))
    .map(({ text }) => text);
  return [...headingsAndCells, ...projectSentences].filter((line) =>
    // The site's name and domain hold the word "us"; "US" is the splitter's "U.S.".
    FIRST_PERSON.test(line.replaceAll('just us', '').replaceAll('just-us.fyi', '')),
  );
}
