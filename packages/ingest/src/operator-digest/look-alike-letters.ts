/**
 * Cyrillic and Greek letters drawn like Latin ones. Printed as `?` they would split a redaction pattern in
 * two (`1 Nonexistent Fixture W?y`), so they are spelled in Latin before any pattern runs.
 */

/** Each letter, then the Latin letter it looks like. Accented forms are decomposed before this is read. */
const LOOK_ALIKE_PAIRS: readonly (readonly [lookAlikes: string, latin: string])[] = [
  ['АΑ', 'A'],
  ['аαɑ', 'a'],
  ['ВΒ', 'B'],
  ['вβЬь', 'b'],
  ['СϹ', 'C'],
  ['сϲ', 'c'],
  ['Ԁ', 'D'],
  ['ԁ', 'd'],
  ['ЕΕ', 'E'],
  ['еεєэ', 'e'],
  ['Ϝ', 'F'],
  ['ғ', 'f'],
  ['Ԍ', 'G'],
  ['ɡ', 'g'],
  ['НΗ', 'H'],
  ['һн', 'h'],
  ['ІӀΙ', 'I'],
  ['іӏιı', 'i'],
  ['Ј', 'J'],
  ['јϳ', 'j'],
  ['КΚ', 'K'],
  ['кκ', 'k'],
  ['Ꮮ', 'L'],
  ['МΜ', 'M'],
  ['мμ', 'm'],
  ['Ν', 'N'],
  ['пηи', 'n'],
  ['ОΟ', 'O'],
  ['оοσө', 'o'],
  ['РΡ', 'P'],
  ['рρ', 'p'],
  ['Ԛ', 'Q'],
  ['ԛ', 'q'],
  ['гя', 'r'],
  ['Ѕ', 'S'],
  ['ѕ', 's'],
  ['ТΤ', 'T'],
  ['тτ', 't'],
  ['υцս', 'u'],
  ['Ѵ', 'V'],
  ['ѵν', 'v'],
  ['Ԝ', 'W'],
  ['ԝωшѡ', 'w'],
  ['ХΧ', 'X'],
  ['хχ', 'x'],
  ['УΥҮ', 'Y'],
  ['уγүұ', 'y'],
  ['Ζ', 'Z'],
  ['ζ', 'z'],
];

const LATIN_BY_LOOK_ALIKE: ReadonlyMap<string, string> = new Map(
  LOOK_ALIKE_PAIRS.flatMap(([lookAlikes, latin]) =>
    [...lookAlikes].map((letter) => [letter, latin] as const),
  ),
);
const NOT_ASCII = /[^ -~]/gu;

/** Pure. The text with every known look-alike letter replaced by its Latin twin. */
export function toLatinLookAlikes(text: string): string {
  return text.replace(NOT_ASCII, (letter) => LATIN_BY_LOOK_ALIKE.get(letter) ?? letter);
}
