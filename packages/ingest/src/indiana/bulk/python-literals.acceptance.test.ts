/**
 * Acceptance tests for the bulk-adapter adversarial cases (card M1-06 attack list): "Python-literal
 * lists with nested quotes." Derived from design §3.5 / §8.2, independent of python-literals.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { parsePythonBoolean, parsePythonStringList } from './python-literals.js';

describe('parsePythonStringList: nested quotes and escapes (attack)', () => {
  it('parses an empty list', () => {
    expect(parsePythonStringList('[]')).toStrictEqual({ ok: true, value: [] });
  });

  it('an empty cell means an empty list', () => {
    expect(parsePythonStringList('')).toStrictEqual({ ok: true, value: [] });
    expect(parsePythonStringList('   ')).toStrictEqual({ ok: true, value: [] });
  });

  it('parses a single-element list', () => {
    expect(parsePythonStringList("['bill']")).toStrictEqual({ ok: true, value: ['bill'] });
  });

  it('parses a double-quoted element that contains a single quote (nested quotes, attack)', () => {
    expect(parsePythonStringList(`["CHILD'S"]`)).toStrictEqual({ ok: true, value: ["CHILD'S"] });
  });

  it('parses a mix of single- and double-quoted elements in one list', () => {
    expect(parsePythonStringList(`['A', "CHILD'S"]`)).toStrictEqual({
      ok: true,
      value: ['A', "CHILD'S"],
    });
  });

  it('parses a single-quoted element containing an escaped single quote', () => {
    expect(parsePythonStringList(String.raw`['it\'s']`)).toStrictEqual({
      ok: true,
      value: ["it's"],
    });
  });

  it('decodes backslash, newline, carriage-return and tab escapes', () => {
    expect(
      parsePythonStringList(String.raw`['a\\b', 'line1\nline2', 'a\tb', 'cr\r']`),
    ).toStrictEqual({
      ok: true,
      value: ['a\\b', 'line1\nline2', 'a\tb', 'cr\r'],
    });
  });

  it('decodes a \\xhh hex escape', () => {
    expect(parsePythonStringList(String.raw`['\x41']`)).toStrictEqual({ ok: true, value: ['A'] });
  });

  it('decodes a \\uhhhh escape', () => {
    expect(parsePythonStringList(`['é']`)).toStrictEqual({ ok: true, value: ['é'] });
  });

  it('decodes a \\Uhhhhhhhh escape (astral plane)', () => {
    expect(parsePythonStringList(String.raw`['\U0001F600']`)).toStrictEqual({
      ok: true,
      value: ['😀'],
    });
  });

  it('passes a literal non-ASCII character straight through with no escape', () => {
    expect(parsePythonStringList("['Reneé']")).toStrictEqual({ ok: true, value: ['Reneé'] });
  });

  it('parses multiple elements with surrounding whitespace tolerated', () => {
    expect(parsePythonStringList("[ 'reading-1' , 'referral-committee' ]")).toStrictEqual({
      ok: true,
      value: ['reading-1', 'referral-committee'],
    });
  });

  it('rejects text that is not a list literal at all', () => {
    expect(parsePythonStringList('not-a-list')).toStrictEqual({
      ok: false,
      error: { literal: 'not-a-list', message: 'not a list literal' },
    });
  });

  it('rejects an unterminated string literal', () => {
    const result = parsePythonStringList("['unterminated");
    expect(result.ok).toBe(false);
  });

  it('rejects trailing text after the closing bracket', () => {
    const result = parsePythonStringList("['a'] trailing");
    expect(result.ok).toBe(false);
  });

  it('rejects an unsupported escape sequence', () => {
    const result = parsePythonStringList(String.raw`['\q']`);
    expect(result.ok).toBe(false);
  });

  it('rejects a malformed hex escape (too few digits)', () => {
    const result = parsePythonStringList(String.raw`['\x4']`);
    expect(result.ok).toBe(false);
  });

  it('rejects a trailing comma with nothing after it', () => {
    const result = parsePythonStringList("['a',]");
    expect(result.ok).toBe(false);
  });

  it('rejects a list containing a non-string element (e.g. a bare number)', () => {
    const result = parsePythonStringList('[1, 2]');
    expect(result.ok).toBe(false);
  });
});

describe('parsePythonBoolean', () => {
  it('parses True and False', () => {
    expect(parsePythonBoolean('True')).toStrictEqual({ ok: true, value: true });
    expect(parsePythonBoolean('False')).toStrictEqual({ ok: true, value: false });
  });

  it('rejects lower-case "true"/"false" (Python capitalises its booleans)', () => {
    expect(parsePythonBoolean('true').ok).toBe(false);
    expect(parsePythonBoolean('false').ok).toBe(false);
  });

  it('rejects anything else', () => {
    expect(parsePythonBoolean('1').ok).toBe(false);
    expect(parsePythonBoolean('').ok).toBe(false);
  });
});
