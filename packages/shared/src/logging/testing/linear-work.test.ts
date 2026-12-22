import { describe, expect, it } from 'vitest';
import { LINE_SCALING_RATIO, leadingFractionOfLine } from './linear-work.js';

describe('leadingFractionOfLine', () => {
  const recordOf = (entryCount: number): Record<string, number> =>
    Object.fromEntries(Array.from({ length: entryCount }, (_, index) => [`key ${index}`, index]));

  it('keeps the leading eighth of the entries, in order, rounding up', () => {
    const line = JSON.stringify(recordOf(17));
    expect(JSON.parse(leadingFractionOfLine(line))).toEqual(recordOf(3));
  });

  it('accepts the line pino writes, with its trailing newline', () => {
    const line = `${JSON.stringify(recordOf(LINE_SCALING_RATIO))}\n`;
    expect(leadingFractionOfLine(line)).toBe('{"key 0":0}');
  });

  it('keeps a __proto__ key as an ordinary entry', () => {
    const line = `{"__proto__":1,${JSON.stringify(recordOf(7)).slice(1)}`;
    expect(leadingFractionOfLine(line)).toBe('{"__proto__":1}');
  });

  it('rejects a line that is not a serialised object, or has too few entries to cut', () => {
    expect(() => leadingFractionOfLine('[1,2,3,4,5,6,7,8]')).toThrow(TypeError);
    expect(() => leadingFractionOfLine('"text"')).toThrow(TypeError);
    expect(() => leadingFractionOfLine('null')).toThrow(TypeError);
    expect(() => leadingFractionOfLine(JSON.stringify(recordOf(LINE_SCALING_RATIO - 1)))).toThrow(
      /at least 8 top-level entries, got 7/,
    );
  });
});
