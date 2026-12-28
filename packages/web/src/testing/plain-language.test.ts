import { describe, expect, it } from 'vitest';
import { sentencesOf } from './plain-language.js';

describe('sentencesOf', () => {
  it.each([
    ['H.R. 1 passed. It was read.', ['H.R. 1 passed.', 'It was read.']],
    ['H.B. 1001 and S.B. 5 passed.', ['H.B. 1001 and S.B. 5 passed.']],
    ['S.J.R. 12 and S. 7 passed.', ['S.J.R. 12 and S. 7 passed.']],
    ['It opens Jan. 5 and ends Dec. 21, 2027.', ['It opens Jan. 5 and ends Dec. 21, 2027.']],
    ['It opens in Jan. The site is new.', ['It opens in Jan.', 'The site is new.']],
    ['The U.S. Senate and U.S. sites.', ['The US Senate and US sites.']],
    ['It covers the U.S. The site is new.', ['It covers the US', 'The site is new.']],
    ['It covers the U.S. just us is new.', ['It covers the US', 'just us is new.']],
    ['It is free (and open.) Next one.', ['It is free (and open.)', 'Next one.']],
    ['It is called ‘free.’ “Next one.” Last.', ['It is called ‘free.’', '“Next one.”', 'Last.']],
    ['Wait… Next one? Yes!', ['Wait…', 'Next one?', 'Yes!']],
    ['One line\nTwo lines', ['One line', 'Two lines']],
  ])('%s', (text, expected) => {
    expect(sentencesOf(text)).toEqual(expected);
  });
});
