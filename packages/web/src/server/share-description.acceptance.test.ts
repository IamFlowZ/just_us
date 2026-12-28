/**
 * M2-29 tester: truncateAtWord at the 160-character boundary and the capped vote description
 * (design §3.5), attacked with inputs the recorded fixtures do not reach.
 */
import { describe, expect, it } from 'vitest';
import { loadVoteFixture } from '../testing/vote-fixtures.js';
import { truncateAtWord } from './truncate-at-word.js';
import { buildVoteDescription } from './vote-page/vote-heading.js';

const LIMIT = 160;
/** A lone UTF-16 surrogate: the mark of a character cut in half. */
const LONE_SURROGATE = /\p{Surrogate}/u;

describe('truncateAtWord at the description limit (M2-29)', () => {
  it('leaves empty text and text of exactly 160 characters alone, and cuts 161', () => {
    expect(truncateAtWord('', LIMIT)).toBe('');
    expect(truncateAtWord('a'.repeat(160), LIMIT)).toBe('a'.repeat(160));
    expect(truncateAtWord('a'.repeat(161), LIMIT)).toBe(`${'a'.repeat(159)}…`);
  });

  it('keeps a word that ends exactly where the room ends', () => {
    const text = `${'a'.repeat(150)} ${'b'.repeat(8)} tail`;
    expect(truncateAtWord(text, LIMIT)).toBe(`${'a'.repeat(150)} ${'b'.repeat(8)}…`);
  });

  it('hard-cuts one word longer than the limit without splitting a character', () => {
    for (const unit of ['😀', 'é', '👨‍👩‍👧‍👦', '漢']) {
      const result = truncateAtWord(unit.repeat(200), LIMIT);
      expect(result.length, unit).toBeLessThanOrEqual(LIMIT);
      expect(result.endsWith('…'), unit).toBe(true);
      expect(LONE_SURROGATE.test(result), unit).toBe(false);
      expect(unit.repeat(200).startsWith(result.slice(0, -1)), unit).toBe(true);
    }
  });

  it('never ends with a space before the mark, whatever punctuation precedes it', () => {
    for (const punctuation of [',', '.', ':', ';', ' —']) {
      const result = truncateAtWord(
        `${'word '.repeat(31)}end${punctuation} ${'z'.repeat(20)}`,
        LIMIT,
      );
      expect(result.length).toBeLessThanOrEqual(LIMIT);
      expect(result).not.toMatch(/\s…$/);
    }
  });
});

describe('the vote description never exceeds 160 characters and keeps the result (M2-29)', () => {
  const view = loadVoteFixture('us-senate-119-1-00531');
  const questions = [
    '',
    'Q',
    'x'.repeat(500),
    'word '.repeat(100),
    '😀'.repeat(200),
    `On the Motion ${'é, '.repeat(90)}`,
  ];

  it.each(questions.map((question, index) => [index, question] as const))(
    'long or odd question %i',
    (_index, question) => {
      const description = buildVoteDescription(
        { ...view, question, documents: [], bill: null },
        'Rejected',
      );
      expect(description.length).toBeLessThanOrEqual(LIMIT);
      expect(description.endsWith(' Result: Rejected.')).toBe(true);
      expect(description).not.toContain('…. ');
      expect(LONE_SURROGATE.test(description)).toBe(false);
    },
  );

  it('stays within 160 for every result length, including one that leaves no room for the question', () => {
    for (let length = 1; length <= 200; length += 1) {
      const description = buildVoteDescription(
        { ...view, question: 'word '.repeat(60), documents: [], bill: null },
        'r'.repeat(length),
      );
      expect(description.length, `result of ${length}`).toBeLessThanOrEqual(LIMIT);
    }
  });

  it('stays within 160 for a vote on a bill, whatever the question and result lengths', () => {
    const billView = loadVoteFixture('us-house-119-2-100');
    expect(billView.bill).not.toBeNull();
    for (const question of ['Q', 'word '.repeat(60), 'x'.repeat(300), '😀'.repeat(150)]) {
      for (let length = 1; length <= 200; length += 1) {
        const description = buildVoteDescription({ ...billView, question }, 'r'.repeat(length));
        expect(description.length, `${question.slice(0, 5)} ${length}`).toBeLessThanOrEqual(LIMIT);
        expect(LONE_SURROGATE.test(description)).toBe(false);
      }
    }
  });
});
