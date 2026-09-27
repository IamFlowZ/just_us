import { describe, expect, it } from 'vitest';
import {
  ESCAPED_WHITESPACE_STAND_IN,
  MAX_NORMALISATION_ROUNDS,
  type NormalisedView,
  normalisedViews,
  sourceSpanOf,
} from './text-normalisation.js';

const NO_BREAK_SPACE = String.fromCharCode(0xa0);
const STAND_IN = ESCAPED_WHITESPACE_STAND_IN;
const HOUSE = String.fromCodePoint(0x1f3e0);

/** The original characters behind decoded code units `[start, end)` of a view. */
function originalTextOf(
  original: string,
  view: NormalisedView,
  start: number,
  end: number,
): string {
  const span = sourceSpanOf(view, start, end);
  return original.slice(span.start, span.end);
}

/** The single view of a string that decodes in exactly one round. */
function onlyView(text: string): NormalisedView {
  const views = normalisedViews(text);
  expect(views).toHaveLength(1);
  const [view] = views;
  if (view === undefined) {
    throw new Error('expected one decoded view');
  }
  return view;
}

/**
 * Every code unit of the view maps to a non-empty span inside the original, and the spans start in
 * order (a view never reorders the original).
 */
function expectConsistentWithOriginal(original: string, view: NormalisedView): void {
  expect(view.sourceStarts).toHaveLength(view.text.length);
  expect(view.sourceEnds).toHaveLength(view.text.length);
  const spansInOrder = view.sourceStarts.every((start: number, index: number) => {
    const end = view.sourceEnds[index] ?? -1;
    return (
      start >= 0 &&
      start < end &&
      end <= original.length &&
      (index === 0 || start >= (view.sourceStarts[index - 1] ?? 0))
    );
  });
  expect(spansInOrder).toBe(true);
}

/** Timed calls per measurement: the fastest is the cost of the work, not of a busy test machine. */
const TIMED_RUNS = 3;

/** The fastest of {@link TIMED_RUNS} timed calls of `work`. */
function fastestRunMs(work: () => unknown): number {
  return Math.min(
    ...Array.from({ length: TIMED_RUNS }, () => {
      const startedAt = performance.now();
      work();
      return performance.now() - startedAt;
    }),
  );
}

/** Deterministic pseudo-random strings (a linear congruential generator; no Math.random in tests). */
function generateStrings(count: number, alphabet: readonly string[]): readonly string[] {
  const modulus = 2 ** 31;
  const multiplier = 1_103_515_245;
  const increment = 12_345;
  const strings: string[] = [];
  let state = 20_260_927;
  for (let index = 0; index < count; index += 1) {
    state = (state * multiplier + increment) % modulus;
    const length = state % 24;
    let text = '';
    for (let position = 0; position < length; position += 1) {
      state = (state * multiplier + increment) % modulus;
      text += alphabet[state % alphabet.length] ?? '';
    }
    strings.push(text);
  }
  return strings;
}

describe('normalisedViews', () => {
  it.each([
    'plain text with no escapes',
    '100% done',
    'a lone % and %zz and %2',
    '',
    '200 W Washington St',
  ])('returns no views for %j (nothing decodes)', (text) => {
    expect(normalisedViews(text)).toEqual([]);
  });

  it('decodes %20 and + to spaces and maps each back to its escape', () => {
    const original = 'a%20b+c';
    const view = onlyView(original);
    expect(view.text).toBe('a b c');
    expect(originalTextOf(original, view, 1, 2)).toBe('%20');
    expect(originalTextOf(original, view, 3, 4)).toBe('+');
    expect(originalTextOf(original, view, 0, 5)).toBe(original);
  });

  it('maps a decoded range to the whole original span, escapes included', () => {
    const original = 'q=200%20W%20Washington%20St%2C%20Indianapolis&x=1';
    const view = onlyView(original);
    const start = view.text.indexOf('200');
    const end = view.text.indexOf('Indianapolis') + 'Indianapolis'.length;
    expect(originalTextOf(original, view, start, end)).toBe(
      '200%20W%20Washington%20St%2C%20Indianapolis',
    );
  });

  it('accepts lowercase hexadecimal escapes', () => {
    expect(onlyView('a%2cb%2Cc').text).toBe('a,b,c');
  });

  it('decodes multi-byte UTF-8 as one character spanning all of its escapes', () => {
    const original = 'Pe%C3%B1a St';
    const view = onlyView(original);
    expect(view.text).toBe('Peña St');
    expect(originalTextOf(original, view, 2, 3)).toBe('%C3%B1');
  });

  it('maps both code units of a character outside the BMP to the same original span', () => {
    const house = String.fromCodePoint(0x1f3e0);
    const original = 'x%F0%9F%8F%A0y';
    const view = onlyView(original);
    expect(view.text).toBe(`x${house}y`);
    expect(sourceSpanOf(view, 1, 2)).toEqual({ start: 1, end: 13 });
    expect(sourceSpanOf(view, 2, 3)).toEqual({ start: 1, end: 13 });
  });

  it('keeps invalid UTF-8 literal but still decodes the ASCII escapes around it', () => {
    expect(onlyView('%20%C3%20').text).toBe(' %C3 ');
    expect(onlyView('%E0%A4%A then%20more').text).toBe('%E0%A4%A then more');
  });

  it('decodes a double-encoded string in a second round mapped to the original', () => {
    const original = 'x=200%2520W';
    const [firstRound, secondRound, ...rest] = normalisedViews(original);
    expect(rest).toEqual([]);
    expect(firstRound?.text).toBe('x=200%20W');
    expect(secondRound?.text).toBe('x=200 W');
    if (secondRound === undefined) {
      throw new Error('expected a second round');
    }
    expect(originalTextOf(original, secondRound, 5, 6)).toBe('%2520');
  });

  it(`stops after ${MAX_NORMALISATION_ROUNDS} rounds`, () => {
    const views = normalisedViews('%252520');
    expect(views.map((view) => view.text)).toEqual(['%2520', '%20']);
  });

  it('omits a second round that would change nothing', () => {
    expect(normalisedViews('a%20b').map((view) => view.text)).toEqual(['a b']);
  });

  it('never throws, and every view is consistent with its original, on generated input', () => {
    const inputs = generateStrings(3_000, ['%', '2', '5', '0', 'C', '3', 'B', 'E', '+', 'a', ' ']);
    const decodedViewCount = inputs.flatMap((original) => normalisedViews(original)).length;
    // The alphabet makes escapes common, so the loop below checks real decodings, not just [].
    expect(decodedViewCount).toBeGreaterThan(1_000);
    for (const original of inputs) {
      for (const view of normalisedViews(original)) {
        expectConsistentWithOriginal(original, view);
      }
    }
  });
});

describe('normalisedViews — legacy %uXXXX escapes', () => {
  it('decodes %uXXXX (either case of the u) to its code unit and maps it back to the escape', () => {
    const original = 'a%u0020b%U002Cc';
    const view = onlyView(original);
    expect(view.text).toBe('a b,c');
    expect(originalTextOf(original, view, 1, 2)).toBe('%u0020');
    expect(originalTextOf(original, view, 3, 4)).toBe('%U002C');
  });

  it('decodes the surrogate pair that escape() writes for a character outside the BMP', () => {
    const original = 'x%uD83C%uDFE0y';
    const view = onlyView(original);
    expect(view.text).toBe(`x${HOUSE}y`);
    expect(originalTextOf(original, view, 1, 3)).toBe('%uD83C%uDFE0');
  });

  it('decodes %uXXXX and %XX escapes side by side', () => {
    expect(onlyView('200%u0020W%20Washington').text).toBe('200 W Washington');
  });

  it.each(['%u12', '%uZZZZ', '%u002', '%u', 'value%u'])(
    'keeps the malformed escape in %j literal',
    (text) => {
      expect(normalisedViews(text)).toEqual([]);
    },
  );
});

describe('normalisedViews — HTML character references', () => {
  it('decodes named references for whitespace and address punctuation, in any letter case', () => {
    const original =
      '200&nbsp;W&NBSP;Washington&Tab;St&comma;&NewLine;Apt&period;&num;2&amp;x&apos;&quot;&sol;';
    expect(onlyView(original).text).toBe(
      `200${NO_BREAK_SPACE}W${NO_BREAK_SPACE}Washington\tSt,\nApt.#2&x'"/`,
    );
  });

  it('decodes the named typographic spaces', () => {
    expect(onlyView('a&ensp;b&emsp;c&thinsp;d').text).toBe(
      `a${String.fromCharCode(0x2002)}b${String.fromCharCode(0x2003)}c${String.fromCharCode(0x2009)}d`,
    );
  });

  it('decodes decimal and hexadecimal references to any character and maps each back whole', () => {
    const original = '200&#32;W&#x20;Washington&#X2c;&#160;St&#x1F3E0;';
    const view = onlyView(original);
    expect(view.text).toBe(`200 W Washington,${NO_BREAK_SPACE}St${HOUSE}`);
    expect(originalTextOf(original, view, 3, 4)).toBe('&#32;');
    expect(originalTextOf(original, view, view.text.length - 2, view.text.length)).toBe(
      '&#x1F3E0;',
    );
  });

  it.each([
    ['an unknown name', 'a&bogus;b'],
    ['inherited property names', '&constructor; &toString; &__proto__;'],
    ['a surrogate code point', '&#xD800; &#57343;'],
    ['a code point past the last one', '&#1114112; &#x110000;'],
    ['a reference with no semicolon', '&nbsp &amp &#32'],
    ['ampersands in prose', 'AT&T; Q&A; R&D'],
    ['empty references', '&#; &#x; &;'],
  ])('keeps %s literal: %j', (_kind, text) => {
    expect(normalisedViews(text)).toEqual([]);
  });

  it('decodes an escaped reference (&amp;nbsp;) in a second round mapped to the original', () => {
    const original = 'a&amp;nbsp;b';
    const [firstRound, secondRound, ...rest] = normalisedViews(original);
    expect(rest).toEqual([]);
    expect(firstRound?.text).toBe('a&nbsp;b');
    expect(secondRound?.text).toBe(`a${NO_BREAK_SPACE}b`);
    if (secondRound === undefined) {
      throw new Error('expected a second round');
    }
    expect(originalTextOf(original, secondRound, 1, 2)).toBe('&amp;nbsp;');
  });

  it('decodes a percent-encoded reference (%26nbsp%3B) in a second round', () => {
    expect(normalisedViews('a%26nbsp%3Bb').map((view) => view.text)).toEqual([
      'a&nbsp;b',
      `a${NO_BREAK_SPACE}b`,
    ]);
  });
});

describe('normalisedViews — JSON-escaped whitespace', () => {
  it('turns a backslash and n, r or t into the stand-in, mapped back to both characters', () => {
    const original = '200\\nW\\tWashington\\r\\nSt';
    const view = onlyView(original);
    expect(view.text).toBe(`200${STAND_IN}W${STAND_IN}Washington${STAND_IN}${STAND_IN}St`);
    expect(originalTextOf(original, view, 3, 4)).toBe('\\n');
    expect(originalTextOf(original, view, 5, 6)).toBe('\\t');
  });

  it('takes a whole run of backslashes (a string serialised more than once) as one escape', () => {
    const original = 'a\\\\\\nb';
    const view = onlyView(original);
    expect(view.text).toBe(`a${STAND_IN}b`);
    expect(originalTextOf(original, view, 1, 2)).toBe('\\\\\\n');
  });

  it.each([
    ['other escapes', 'C:\\Users\\x \\" \\/ \\b'],
    ['a JSON unicode escape (not decoded)', '\\u0041'],
    ['a trailing backslash', 'trailing \\'],
    ['a run of backslashes before another letter', '\\\\\\\\x'],
  ])('keeps %s literal: %j', (_kind, text) => {
    expect(normalisedViews(text)).toEqual([]);
  });

  it('uses a stand-in that is not whitespace to \\s, so the address pattern decides where it counts', () => {
    expect(/\s/.test(ESCAPED_WHITESPACE_STAND_IN)).toBe(false);
  });
});

describe('normalisedViews — every kind of sequence together', () => {
  it('decodes +, %XX, %uXXXX, references and JSON escapes side by side in one round', () => {
    const original = 'a+b%20c%u0020d&#32;e&nbsp;f\\tg';
    const view = onlyView(original);
    expect(view.text).toBe(`a b c d e${NO_BREAK_SPACE}f${STAND_IN}g`);
    expectConsistentWithOriginal(original, view);
  });

  it('never throws, and every view is consistent with its original, on generated input of every sequence kind', () => {
    const alphabet = [
      '&nbsp;',
      '&amp;',
      '&#32;',
      '&#x2C;',
      '&#xD800;',
      '&bogus;',
      '&',
      '#',
      ';',
      '%u0020',
      '%uD83C',
      '%u12',
      '%20',
      '%C3',
      '%A9',
      '%25',
      '%26',
      '%',
      '\\n',
      '\\',
      'n',
      '+',
      'a',
      ' ',
    ];
    const inputs = generateStrings(3_000, alphabet);
    const decodedViewCount = inputs.flatMap((original) => normalisedViews(original)).length;
    // Most generated strings decode, so the loop below checks real views, not just [].
    expect(decodedViewCount).toBeGreaterThan(1_500);
    for (const original of inputs) {
      for (const view of normalisedViews(original)) {
        expectConsistentWithOriginal(original, view);
      }
    }
  });
});

describe('normalisedViews — bounded work', () => {
  const QUARTER_MEBIBYTE = 256 * 1_024;
  /** The cap on normalising a 256 KiB line (the whole scrub of one is held to the same budget). */
  const NORMALISATION_BUDGET_MS = 100;
  const filler =
    'Processed HB 1001 - roll call 119-2-00244 recorded 57-41; GEOID 18097; ' +
    'ingest federal:bills:119 at 2026-09-26T00:00:00Z. 200 W Washington St, Indianapolis. ';
  const mixed = filler.repeat(Math.ceil(QUARTER_MEBIBYTE / filler.length));
  /** `text` cut to a quarter mebibyte. */
  const quarterMebibyteOf = (text: string): string => text.slice(0, QUARTER_MEBIBYTE);

  it.each([
    ['a run of backslashes', '\\'.repeat(QUARTER_MEBIBYTE)],
    ['runs of backslashes that end in another letter', `${'\\'.repeat(999)}x`.repeat(262)],
    ['JSON escapes only', '\\n'.repeat(QUARTER_MEBIBYTE / 2)],
    ['an unterminated reference', `&${'a'.repeat(QUARTER_MEBIBYTE - 1)}`],
    ['unterminated numeric references', quarterMebibyteOf(`&#${'1'.repeat(30)}`.repeat(8_192))],
    ['one run of invalid UTF-8 escapes', '%C3'.repeat(QUARTER_MEBIBYTE / 4)],
    ['a percent-encoded line', quarterMebibyteOf(encodeURIComponent(mixed))],
    [
      'a twice percent-encoded line',
      quarterMebibyteOf(encodeURIComponent(encodeURIComponent(mixed))),
    ],
    [
      'a line with &amp;nbsp; for every space',
      quarterMebibyteOf(mixed.replaceAll(' ', '&amp;nbsp;')),
    ],
    [
      'a line with JSON-escaped line breaks for every space',
      quarterMebibyteOf(mixed.replaceAll(' ', '\\n')),
    ],
  ])('normalises %s within budget', (_shape, text) => {
    const views = normalisedViews(text);
    expect(views.length).toBeLessThanOrEqual(MAX_NORMALISATION_ROUNDS);
    for (const view of views) {
      expect(view.text.length).toBeLessThanOrEqual(text.length);
    }
    expect(fastestRunMs(() => normalisedViews(text))).toBeLessThan(NORMALISATION_BUDGET_MS);
  });
});

describe('sourceSpanOf', () => {
  const view = onlyView('a%20b');

  it('throws a RangeError for an empty span', () => {
    expect(() => sourceSpanOf(view, 1, 1)).toThrow(RangeError);
  });

  it('throws a RangeError for a span past the end of the view', () => {
    expect(() => sourceSpanOf(view, 0, view.text.length + 1)).toThrow(RangeError);
  });
});
