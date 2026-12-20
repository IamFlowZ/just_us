import { describe, expect, it } from 'vitest';
import {
  LOOKUP_ADDRESS_FIELD,
  LOOKUP_FORM_FIELD_MAX_CHARACTERS,
  parseLookupForm,
} from './lookup-form-schema.js';

function form(entries: ReadonlyArray<readonly [string, string | Blob]>): FormData {
  const data = new FormData();
  for (const [name, value] of entries) {
    data.append(name, value);
  }
  return data;
}

describe('parseLookupForm', () => {
  it('reads the one field', () => {
    expect(
      parseLookupForm(form([[LOOKUP_ADDRESS_FIELD, '20 E Main St, Nashville, IN 47448']])),
    ).toEqual({
      kind: 'parsed',
      rawAddress: '20 E Main St, Nashville, IN 47448',
    });
  });

  it('reads a missing field as empty (parseAddressInput then says "empty")', () => {
    expect(parseLookupForm(form([['other', 'x']]))).toEqual({ kind: 'parsed', rawAddress: '' });
  });

  it('accepts up to the generous cap and calls anything longer malformed', () => {
    const atCap = 'a'.repeat(LOOKUP_FORM_FIELD_MAX_CHARACTERS);
    expect(parseLookupForm(form([[LOOKUP_ADDRESS_FIELD, atCap]]))).toEqual({
      kind: 'parsed',
      rawAddress: atCap,
    });
    expect(parseLookupForm(form([[LOOKUP_ADDRESS_FIELD, `${atCap}a`]]))).toEqual({
      kind: 'malformed',
    });
  });

  it('calls a file upload or a repeated field malformed', () => {
    expect(parseLookupForm(form([[LOOKUP_ADDRESS_FIELD, new Blob(['x'])]]))).toEqual({
      kind: 'malformed',
    });
    expect(
      parseLookupForm(
        form([
          [LOOKUP_ADDRESS_FIELD, 'a'],
          [LOOKUP_ADDRESS_FIELD, 'b'],
        ]),
      ),
    ).toEqual({ kind: 'malformed' });
  });

  it('never returns more than the two kinds (no zod issue that could quote the input)', () => {
    const result = parseLookupForm(form([[LOOKUP_ADDRESS_FIELD, 'x'.repeat(5_000)]]));
    expect(Object.keys(result)).toEqual(['kind']);
  });
});
