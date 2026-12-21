import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random.js';
import {
  isLocationKey,
  REDACTED_ADDRESS_PLACEHOLDER,
  redactSerializedLogLine,
  scrubStreetAddresses,
} from './redaction.js';
import { addressCaseText, generateAddressCase } from './testing/address-grammar.js';

/**
 * Independent acceptance and adversarial tests for M1-11, written from the card and the design's
 * decision table, not from the implementer's tests. Every address here is invented or a public
 * building.
 */

const PLACEHOLDER = REDACTED_ADDRESS_PLACEHOLDER;

/** Encodes `text` into the views the scrubber claims to read. */
const percentOnce = (text: string): string => encodeURIComponent(text);
const percentTwice = (text: string): string => encodeURIComponent(encodeURIComponent(text));

describe('M1-11 residual 1: lowercase typeless addresses', () => {
  const caught = [
    '1600 pennsylvania, washington, dc 20500',
    '1600 pennsylvania, new york city, ny 10001',
    '200 w washington, indianapolis, in 46204',
  ];
  for (const address of caught) {
    it(`catches "${address}" plain, once and twice percent-encoded`, () => {
      expect(scrubStreetAddresses(address)).toBe(PLACEHOLDER);
      expect(scrubStreetAddresses(percentOnce(address))).toBe(PLACEHOLDER);
      expect(scrubStreetAddresses(percentTwice(address))).toBe(PLACEHOLDER);
    });
    it(`catches "${address}" inside surrounding prose and keeps the prose`, () => {
      expect(scrubStreetAddresses(`looked up ${address} ok`)).toBe(`looked up ${PLACEHOLDER} ok`);
    });
  }

  it('accepts the documented unconfirmed forms (no commas, ZIP only, no ZIP)', () => {
    for (const accepted of [
      '1600 pennsylvania washington dc',
      '1600 pennsylvania 20500',
      '1600 pennsylvania, washington',
    ]) {
      expect(scrubStreetAddresses(accepted)).toBe(accepted);
    }
  });
});

describe('M1-11: realistic log prose is not altered', () => {
  const innocent = [
    'attempt 3, delay 250 ms, status 200',
    'retried 5 times, waited 12 seconds, st 20500',
    'SELECT * FROM bills WHERE id = 12 AND congress = 119, limit 50',
    'insert into votes (a, b) values (1, 2), (3, 4), (5, 6)',
    'fetched 12 bills, 3 votes, in 2026-12-21 10:00',
    'https://api.congress.gov/v3/bill/119/hr/1234?format=json, 200',
    '550e8400-e29b-41d4-a716-446655440000, 12345',
    'HR 1234, S 567, in 119 ok 46032',
    'processed 15 rows, 2 errors, in ok 12345',
    'waited 3 seconds, in, 46032',
    '2026-12-21T10:00:00Z, 12 bills, indiana',
    'step 4 of 9, in 12345',
    '4 attempts, in 30000 ms',
    'updated 5 rows, in 12345 ms',
    'Two St. Louis games',
    'Twelve Dr. Smith visits',
    'Five Dr Who episodes',
    'Twenty Ave Maria, IN 46032',
    'one st louis game, mo 63101',
    'At 57 votes needed to run',
    '20 bills this way',
  ];
  for (const line of innocent) {
    it(`keeps "${line}"`, () => {
      expect(scrubStreetAddresses(line)).toBe(line);
    });
  }
});

describe('M1-11: known false positives (pinned so the set cannot grow silently)', () => {
  // Fix pass (2026-12-21): the timing and progress lines of shape
  // <n> <word>, <1-3 words>, in <5-digit number> that this list used to pin as lost
  // ("3 times, then gave up, in 30000 ms", "fetched 7 pages, ok, in 20500 ms", "gave up after 3
  // times, then, in 30000 ms") are now kept: see the next describe. What remains lost:
  const knownLost: ReadonlyArray<readonly [string, string]> = [
    // Final pass: "tries" joined the count-noun stoplist; a noun off it still reads as a street.
    ['took 7 hops, ok, in 20500', `took ${PLACEHOLDER}`],
    ['One Hundred St. Louis fans', `${PLACEHOLDER} fans`],
  ];
  for (const [input, expected] of knownLost) {
    it(`documents "${input}"`, () => {
      expect(scrubStreetAddresses(input)).toBe(expected);
    });
  }
});

describe('M1-11 fix pass: timing and progress lines are kept', () => {
  for (const line of [
    '3 times, then gave up, in 30000 ms',
    'fetched 7 pages, ok, in 20500 ms',
    'gave up after 3 times, then, in 30000 ms',
    'checked 100 items, in progress, in 12345',
    'loaded 3 rows, de, in 19901',
  ]) {
    it(`keeps "${line}"`, () => {
      expect(scrubStreetAddresses(line)).toBe(line);
    });
  }
});

describe('M1-11 residual 3: spelled-out house numbers', () => {
  it('catches spelled numbers before a distinctive street type, in any case', () => {
    for (const address of [
      'One Hundred Main Street, Indianapolis, IN 46204',
      'Twelve Oak St, Carmel, IN 46032',
      'sixteen hundred pennsylvania avenue, washington, dc 20500',
      'SIXTEEN HUNDRED PENNSYLVANIA AVE NW',
    ]) {
      expect(scrubStreetAddresses(`at ${address}`)).toBe(`at ${PLACEHOLDER}`);
    }
  });
  it('accepts a spelled number with an everyday-word type', () => {
    expect(scrubStreetAddresses('One Microsoft Way')).toBe('One Microsoft Way');
  });
});

describe('M1-11 residual 5: military addresses', () => {
  it('catches APO/FPO/DPO lines in any case, with and without a lead', () => {
    for (const address of [
      'PSC 1234 Box 5, APO AE 09012',
      'Unit 1234 Box 5, fpo ap 96601',
      'CMR 450 Box 12, DPO AA 34001',
      'APO AE 09012',
    ]) {
      expect(scrubStreetAddresses(`mail to ${address} now`)).toBe(`mail to ${PLACEHOLDER} now`);
      expect(scrubStreetAddresses(percentOnce(address))).not.toMatch(/(?:apo|fpo|dpo)/i);
    }
  });
  it('does not take ordinary "Unit 5" log text', () => {
    expect(scrubStreetAddresses('Unit 1234 Box 5 failed')).toBe('Unit 1234 Box 5 failed');
    expect(scrubStreetAddresses('unit 5 ready')).toBe('unit 5 ready');
  });
});

describe('M1-11 residuals 6 and 7: long cities and escaped breaks', () => {
  it('takes cities of up to five words when a capitalised state and ZIP follow', () => {
    expect(scrubStreetAddresses('10 Main St, Old Fort Wayne Ridge Heights, IN 46808')).toBe(
      PLACEHOLDER,
    );
  });
  it('takes the whole tail across an escaped line break in a serialised line', () => {
    for (const separator of ['\n', '\r\n', '\t']) {
      const line = JSON.stringify({ msg: `1 Main St${separator}Indianapolis, IN 46204` });
      const out = redactSerializedLogLine(line);
      expect(out).not.toMatch(/Indianapolis|46204|Main/);
      expect(JSON.parse(out)).toEqual({ msg: PLACEHOLDER });
    }
  });
  it('takes the tail across a break in double-encoded JSON', () => {
    const inner = JSON.stringify({ b: '1 Main St\nOld Fort Wayne Heights, IN 46808' });
    const outer = JSON.stringify({ msg: inner });
    const out = redactSerializedLogLine(outer);
    expect(out).not.toMatch(/Heights|46808|Fort|Wayne|Main/);
    const triple = JSON.stringify({ msg: JSON.stringify({ msg: inner }) });
    expect(redactSerializedLogLine(triple)).not.toMatch(/Heights|46808|Fort|Wayne|Main/);
  });
  it('does not swallow the next JSON field after an unconfirmed break', () => {
    const line = JSON.stringify({ msg: '1 Main St\nIndianapolis', next: 'keepme' });
    expect(redactSerializedLogLine(line)).toContain('keepme');
  });
});

describe('M1-11 location keys', () => {
  const locationKeys = [
    'zip5',
    'zip4',
    'zipPlus4',
    'zip_plus_4',
    'residentZip',
    'postal',
    'userLat',
    'homeLng',
    'homeZip5',
    'homeZIP',
    'home_zip',
    'user-lat',
    'userLON',
    'mapCoords',
    'ZipCode',
    'zip',
    'lat',
    'lng',
    'ipAddr',
    'matchedCoordinate',
    'userPostal',
    'postcode',
  ];
  const ordinaryKeys = [
    'template',
    'plat',
    'format',
    'unzip',
    'gzip',
    'isLong',
    'tooLong',
    'latency',
    'zipper',
    'zipFile',
    'salon',
    'relat',
    'flat',
    'coordinator',
    'location',
    'postCount',
    'longRunning',
    'platform',
    'chat',
    'translation',
    'violation',
    'legislatorCount',
  ];
  for (const key of locationKeys) {
    it(`treats "${key}" as a location key`, () => expect(isLocationKey(key)).toBe(true));
  }
  for (const key of ordinaryKeys) {
    it(`keeps "${key}"`, () => expect(isLocationKey(key)).toBe(false));
  }
  it('drops a camelCase location key from a serialised line at depth', () => {
    const out = redactSerializedLogLine(
      JSON.stringify({ msg: 'ok', a: [{ homeZip5: '46032', keep: 1 }] }),
    );
    expect(out).not.toContain('46032');
    expect(JSON.parse(out)).toMatchObject({ msg: 'ok', a: [{ keep: 1 }] });
  });
  it('is stateless across repeated calls (no global regex lastIndex)', () => {
    for (let round = 0; round < 5; round += 1) {
      expect(isLocationKey('userLat')).toBe(true);
      expect(isLocationKey('plat')).toBe(false);
    }
  });
});

describe('M1-11: scrubber is idempotent and stable on its own placeholder', () => {
  it('leaves a legitimate "[redacted" fragment in a value alone', () => {
    const line = JSON.stringify({ msg: 'value [redacted-address] and [redacted kept' });
    expect(JSON.parse(redactSerializedLogLine(line))).toEqual(JSON.parse(line));
  });
});

describe('M1-11: seeded grammar determinism', () => {
  it('generates the same cases from the same seed and different ones from another', () => {
    const generate = (seed: number): string[] => {
      const random = createSeededRandom(seed);
      return Array.from({ length: 200 }, () =>
        addressCaseText(generateAddressCase(random, 'none')),
      );
    };
    expect(generate(42)).toEqual(generate(42));
    expect(generate(42)).not.toEqual(generate(43));
    expect(new Set(generate(42)).size).toBeGreaterThan(150);
  });
});
