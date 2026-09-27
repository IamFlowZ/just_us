import { describe, expect, it } from 'vitest';
import {
  isLocationKey,
  MAX_REDACTION_DEPTH,
  REDACTED_ADDRESS_PLACEHOLDER,
  REDACTED_DEPTH_PLACEHOLDER,
  redactLogRecord,
  redactSerializedLogLine,
  scrubStreetAddresses,
} from './redaction.js';

/**
 * Derived from the acceptance criterion "Logger never emits a field named `address` or a value
 * matching a street-address pattern" and the pattern test-vector table in
 * docs/design/M1-03-http-client.md §3.4. These are real strings quoted from docs/research (or the
 * design's own vector table), not fabricated.
 */
describe('scrubStreetAddresses — design §3.4 vector table', () => {
  it.each([
    ['200 W Washington St, Indianapolis, IN 46204'],
    ['200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204'],
    ['100 MAIN ST, NASHVILLE, IN, 47448'],
    ['101 w ohio st'],
    ['PO Box 7083, Indianapolis, IN 46207'],
  ])('fully replaces %s with the placeholder', (address) => {
    expect(scrubStreetAddresses(address)).toBe(REDACTED_ADDRESS_PLACEHOLDER);
  });

  it('replaces only the address portion of a longer sentence', () => {
    expect(scrubStreetAddresses('resolving 2405 N Wells St, Fort Wayne')).toBe(
      `resolving ${REDACTED_ADDRESS_PLACEHOLDER}`,
    );
  });

  it.each([
    ['On the Cloture Motion S.Amdt. 4308 to H.R. 6644'],
    ['119th Congress'],
    ['HB 1032 - Smaltz - 3rd Reading'],
    ['Roll Call 28: Bill Passed'],
    ['vote_menu_119_2.xml'],
    ['S391'],
    ['IN-CD-07'],
    ['2026-09-26T00:00:00Z'],
    ['5000 requests per hour'],
  ])('never touches non-address text: %s', (text) => {
    expect(scrubStreetAddresses(text)).toBe(text);
  });

  it('does not match a building name with no street suffix (documented gap; the `address` key rule covers this case instead)', () => {
    expect(scrubStreetAddresses('303 Hart Senate Office Building')).toBe(
      '303 Hart Senate Office Building',
    );
  });

  it('does not match a bare city/state/ZIP with no street (documented: redaction is the safety net, not the control)', () => {
    expect(scrubStreetAddresses('Indianapolis, IN 46204')).toBe('Indianapolis, IN 46204');
  });
});

describe('scrubStreetAddresses — adversarial: attack-first vectors', () => {
  it('DEFECT CHECK: a URL-encoded address in a log string is not redacted', () => {
    // A percent-encoded query string (e.g. a Census Geocoder URL logged verbatim by a caller
    // mistake, or a redirect Location on a non-Census host) still carries the resident's address in
    // plain sight once decoded, but the address pattern requires literal whitespace between tokens.
    const encoded =
      'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=200%20W%20Washington%20St%2C%20Indianapolis%2C%20IN%2046204';
    const scrubbed = scrubStreetAddresses(encoded);
    // Decoding shows the same address the plain-text vectors above redact without hesitation.
    expect(decodeURIComponent(encoded)).toContain('200 W Washington St, Indianapolis, IN 46204');
    // This assertion encodes the acceptance guarantee ("no value matching a street-address
    // pattern"); if it fails, the gap is real and is reported as a defect, not weakened.
    expect(scrubbed).not.toContain('200%20W%20Washington%20St');
  });

  it('DEFECT CHECK: a post-directional address ("...Ave NW, City, ST 12345") leaks its city/state/ZIP tail', () => {
    // The pattern's optional pre-directional group only fires right after the house number
    // (`\d+ [N|S|E|W]? name words SUFFIX`); a post-directional sitting between the suffix and the
    // ", City, ST ZIP" tail is not consumed, so the tail-matching group (which expects a comma
    // immediately) never engages.
    const address = '1600 Pennsylvania Ave NW, Washington, DC 20500';
    const scrubbed = scrubStreetAddresses(address);
    expect(scrubbed).toBe(REDACTED_ADDRESS_PLACEHOLDER);
  });

  it('DEFECT CHECK: a post-directional address with a unit ("...St NW Apt 2") leaks the unit', () => {
    const address = '500 Main St NW Apt 2';
    const scrubbed = scrubStreetAddresses(address);
    expect(scrubbed).toBe(REDACTED_ADDRESS_PLACEHOLDER);
  });
});

describe('isLocationKey', () => {
  it.each(['address', 'matchedAddress', 'addressComponents', 'streetName', 'homeAddress'])(
    'flags %s (substring match on address/street)',
    (key) => {
      expect(isLocationKey(key)).toBe(true);
    },
  );

  it.each([
    'lat',
    'lng',
    'lon',
    'latitude',
    'longitude',
    'coordinates',
    'coords',
    'zip',
    'zipcode',
  ])('flags the exact location key %s', (key) => {
    expect(isLocationKey(key)).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(isLocationKey('ADDRESS')).toBe(true);
    expect(isLocationKey('Zip')).toBe(true);
  });

  it.each(['bioguideId', 'billNumber', 'name', 'status', 'county'])(
    'does not flag an unrelated key %s',
    (key) => {
      expect(isLocationKey(key)).toBe(false);
    },
  );
});

describe('redactLogRecord', () => {
  it('drops a location key at the top level', () => {
    expect(redactLogRecord({ address: '200 W Washington St', bioguideId: 'X1' })).toEqual({
      bioguideId: 'X1',
    });
  });

  it('drops a location key nested at depth 3', () => {
    const input = { a: { b: { c: { address: '200 W Washington St', ok: true } } } };
    expect(redactLogRecord(input)).toEqual({ a: { b: { c: { ok: true } } } });
  });

  it('drops location keys inside array elements', () => {
    const input = { items: [{ address: '1 Main St', id: 1 }, { id: 2 }] };
    expect(redactLogRecord(input)).toEqual({ items: [{ id: 1 }, { id: 2 }] });
  });

  it('scrubs a street address found in a string value regardless of key name', () => {
    const input = { msg: 'at 200 W Washington St, Indianapolis, IN 46204' };
    expect(redactLogRecord(input)).toEqual({ msg: `at ${REDACTED_ADDRESS_PLACEHOLDER}` });
  });

  it('recurses through both arrays and objects together', () => {
    const input = { list: [{ nested: { address: 'x' } }] };
    expect(redactLogRecord(input)).toEqual({ list: [{ nested: {} }] });
  });

  it('replaces a subtree deeper than MAX_REDACTION_DEPTH with a placeholder rather than passing it through unscanned', () => {
    // Build an object nested exactly one level past the cap so the address at the bottom would
    // otherwise reach the sink unscanned.
    let deep: unknown = { address: '1 Leak St' };
    for (let i = 0; i < MAX_REDACTION_DEPTH; i += 1) {
      deep = { nested: deep };
    }
    const result = redactLogRecord({ top: deep }) as { top: unknown };
    expect(JSON.stringify(result)).not.toContain('Leak St');
    expect(JSON.stringify(result)).toContain(REDACTED_DEPTH_PLACEHOLDER);
  });

  it('leaves primitives, null and non-address strings untouched', () => {
    expect(redactLogRecord(null)).toBeNull();
    expect(redactLogRecord(42)).toBe(42);
    expect(redactLogRecord(true)).toBe(true);
    expect(redactLogRecord('119th Congress')).toBe('119th Congress');
  });
});

describe('redactSerializedLogLine', () => {
  it('parses a JSON log line, redacts it, and re-serializes with a trailing newline', () => {
    const line = JSON.stringify({ level: 30, address: '1 Main St', msg: 'ok' });
    const result = redactSerializedLogLine(line);
    expect(result.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(result);
    expect(parsed).toEqual({ level: 30, msg: 'ok' });
  });

  it('falls back to scrubbing raw text when the line is not valid JSON', () => {
    const line = 'not json but has 200 W Washington St in it';
    expect(redactSerializedLogLine(line)).toBe(
      `not json but has ${REDACTED_ADDRESS_PLACEHOLDER} in it`,
    );
  });
});
