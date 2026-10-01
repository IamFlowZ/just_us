import { describe, expect, it } from 'vitest';
import { collapseWhitespace, flattenSenateQuestion } from './senate-question.js';

describe('flattenSenateQuestion', () => {
  it('keeps plain text', () => {
    expect(flattenSenateQuestion('On the Nomination')).toBe('On the Nomination');
  });

  it('puts the text before the measure of mixed content', () => {
    expect(flattenSenateQuestion({ measure: 'S.Amdt. 6776', '#text': 'On the Amendment' })).toBe(
      'On the Amendment S.Amdt. 6776',
    );
  });

  it('handles a measure without text and collapses whitespace', () => {
    expect(flattenSenateQuestion({ measure: 'S.Amdt. 6776' })).toBe('S.Amdt. 6776');
    expect(flattenSenateQuestion('On the Concurrent Resolution\n         ')).toBe(
      'On the Concurrent Resolution',
    );
    expect(flattenSenateQuestion({ '#text': 'On  the\n Amendment ' })).toBe('On the Amendment');
  });
});

describe('collapseWhitespace', () => {
  it('collapses runs and trims', () => {
    expect(collapseWhitespace('  a \n\t b  ')).toBe('a b');
    expect(collapseWhitespace('')).toBe('');
  });
});
