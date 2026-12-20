import { createSecret, unwrapOrThrow } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { type AddressInput, parseAddressInput } from '../address-input.js';
import {
  MATCHED_ADDRESS_SECRET_LABEL,
  type MatchedAddress,
} from '../census/geocoder-response-schema.js';
import { STATEHOUSE_FIXTURE } from '../testing/geocoder-fixture-addresses.js';
import { checkZipCorrection, ZIP_CHECKS } from './zip-correction.js';

function typed(text: string): AddressInput {
  return unwrapOrThrow(parseAddressInput(text), () => new Error('invalid test address'));
}

function matched(text: string): MatchedAddress {
  return createSecret(MATCHED_ADDRESS_SECRET_LABEL, text);
}

/** The Census's echo for the Statehouse (a public building). */
const STATEHOUSE_MATCH = matched(STATEHOUSE_FIXTURE.expected.matchedAddress);

describe('checkZipCorrection', () => {
  it('is zip-changed when the typed ZIP differs from the matched one', () => {
    expect(
      checkZipCorrection(typed('200 W Washington St, Indianapolis, IN 46201'), STATEHOUSE_MATCH),
    ).toBe('zip-changed');
  });

  it('is zip-unchanged when they agree, whatever the case of the rest', () => {
    expect(checkZipCorrection(typed(STATEHOUSE_FIXTURE.input), STATEHOUSE_MATCH)).toBe(
      'zip-unchanged',
    );
    expect(
      checkZipCorrection(typed('200 w washington st, indianapolis, in 46204'), STATEHOUSE_MATCH),
    ).toBe('zip-unchanged');
    expect(
      checkZipCorrection(typed('200 W WASHINGTON ST, INDIANAPOLIS, IN 46204'), STATEHOUSE_MATCH),
    ).toBe('zip-unchanged');
  });

  it('reads the five digits of a ZIP+4 on either side', () => {
    expect(
      checkZipCorrection(
        typed('200 W Washington St, Indianapolis, IN 46204-2728'),
        STATEHOUSE_MATCH,
      ),
    ).toBe('zip-unchanged');
    expect(
      checkZipCorrection(
        typed('200 W Washington St, Indianapolis, IN 46201-1234'),
        matched('200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204-2728'),
      ),
    ).toBe('zip-changed');
  });

  it('is no-zip-entered when the resident typed no ZIP', () => {
    expect(
      checkZipCorrection(typed('200 W Washington St, Indianapolis, IN'), STATEHOUSE_MATCH),
    ).toBe('no-zip-entered');
  });

  it('does not take a five-digit house number at the start for a ZIP: only a later group counts', () => {
    expect(checkZipCorrection(typed('46204 Main St, Indianapolis, IN'), STATEHOUSE_MATCH)).toBe(
      'no-zip-entered',
    );
    expect(
      checkZipCorrection(typed('46204 Main St, Indianapolis, IN 46201'), STATEHOUSE_MATCH),
    ).toBe('zip-changed');
    expect(
      checkZipCorrection(typed('46201 Main St, Indianapolis, IN 46204'), STATEHOUSE_MATCH),
    ).toBe('zip-unchanged');
  });

  it('takes the last group when several appear', () => {
    expect(
      checkZipCorrection(
        typed('200 W Washington St 46201, Indianapolis, IN 46204'),
        STATEHOUSE_MATCH,
      ),
    ).toBe('zip-unchanged');
  });

  it('ignores longer digit runs', () => {
    expect(
      checkZipCorrection(typed('200 W Washington St, Indianapolis, IN 462041'), STATEHOUSE_MATCH),
    ).toBe('no-zip-entered');
  });

  it('is no-zip-in-match when the Census echo has none', () => {
    expect(
      checkZipCorrection(
        typed(STATEHOUSE_FIXTURE.input),
        matched('200 W WASHINGTON ST, INDIANAPOLIS, IN'),
      ),
    ).toBe('no-zip-in-match');
  });

  it('never throws, and returns only a vocabulary word', () => {
    for (const text of ['x', '1', '12345', '00000 00000', ', 46204', '-46204', '46204-']) {
      const word = checkZipCorrection(typed(text), matched(text));
      expect(ZIP_CHECKS).toContain(word);
    }
  });
});
