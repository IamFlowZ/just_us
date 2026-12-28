import { describe, expect, it } from 'vitest';
import { parseSubscribeForm, SUBSCRIBE_FIELD_MAX_CHARACTERS } from './subscribe-form-schema.js';

function formOf(entries: ReadonlyArray<readonly [string, string | File]>): FormData {
  const form = new FormData();
  for (const [name, value] of entries) {
    form.append(name, value);
  }
  return form;
}

describe('parseSubscribeForm', () => {
  it('reads the two fields and ignores others', () => {
    const form = formOf([
      ['email', ' resident@example.invalid '],
      ['districts', 'signed'],
      ['other', 'x'],
    ]);
    expect(parseSubscribeForm(form)).toEqual({
      kind: 'parsed',
      rawEmail: ' resident@example.invalid ',
      rawSelection: 'signed',
    });
  });

  it('reads a missing field as empty', () => {
    expect(parseSubscribeForm(formOf([]))).toEqual({
      kind: 'parsed',
      rawEmail: '',
      rawSelection: '',
    });
  });

  it.each([
    [
      'a repeated field',
      [
        ['email', 'a'],
        ['email', 'b'],
      ],
    ],
    ['a file', [['districts', new File(['x'], 'x.txt')]]],
    ['an over-long value', [['email', 'a'.repeat(SUBSCRIBE_FIELD_MAX_CHARACTERS + 1)]]],
  ] as const)('refuses %s', (_label, entries) => {
    expect(parseSubscribeForm(formOf(entries))).toEqual({ kind: 'malformed' });
  });
});
