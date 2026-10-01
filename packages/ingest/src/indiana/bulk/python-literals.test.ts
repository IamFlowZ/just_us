import { describe, expect, it } from 'vitest';
import { parsePythonBoolean, parsePythonStringList } from './python-literals.js';

describe('parsePythonStringList', () => {
  it.each([
    ['', []],
    ['[]', []],
    ['[ ]', []],
    ["['bill']", ['bill']],
    ["['reading-1', 'referral-committee']", ['reading-1', 'referral-committee']],
    [`['A', "CHILD'S"]`, ['A', "CHILD'S"]],
    // Real 2026 subject cell: repr() switches to double quotes around an apostrophe.
    [
      `["AGENCIES; Department of Veteran's Affairs (DVA)", 'COURTS; Generally']`,
      ["AGENCIES; Department of Veteran's Affairs (DVA)", 'COURTS; Generally'],
    ],
    ["[ 'a' , 'b' ]", ['a', 'b']],
    ["['Québec']", ['Québec']],
  ])('parses %s', (literal, expected) => {
    expect(parsePythonStringList(literal)).toEqual({ ok: true, value: expected });
  });

  it('decodes every escape repr() writes', () => {
    const literal = String.raw`['back\\slash', 'it\'s', "q\"q", 'a\nb', 'c\rd', 'e\tf', '\x41', 'é', '\U0001F600']`;
    expect(parsePythonStringList(literal)).toEqual({
      ok: true,
      value: ['back\\slash', "it's", 'q"q', 'a\nb', 'c\rd', 'e\tf', 'A', 'é', '😀'],
    });
  });

  it.each([
    ["['a'", 'not a list literal'],
    ["['a',]", 'expected a quoted string at offset 5'],
    ['[1, 2]', 'expected a quoted string at offset 1'],
    ["['a' 'b']", 'expected , or ] at offset 5'],
    ["['a'] extra", 'not a list literal'],
    ["['a']]", 'text after the closing bracket'],
    ["['open]", 'unterminated string'],
    [String.raw`['\q']`, String.raw`unsupported escape \q at offset 2`],
    [String.raw`['\x4']`, String.raw`malformed \x escape at offset 2`],
    [String.raw`['\U00110000']`, 'code point out of range at offset 2'],
    ["'bill'", 'not a list literal'],
    ['None', 'not a list literal'],
  ])('rejects %s', (literal, message) => {
    expect(parsePythonStringList(literal)).toEqual({ ok: false, error: { literal, message } });
  });
});

describe('parsePythonBoolean', () => {
  it('parses True and False', () => {
    expect(parsePythonBoolean('True')).toEqual({ ok: true, value: true });
    expect(parsePythonBoolean('False')).toEqual({ ok: true, value: false });
  });

  it.each(['true', 'false', '', '1', 'None', 'toString'])('rejects %j', (literal) => {
    expect(parsePythonBoolean(literal)).toEqual({
      ok: false,
      error: { literal, message: 'expected True or False' },
    });
  });
});
