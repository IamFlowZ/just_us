import { describe, expect, it } from 'vitest';
import {
  REDACTED_ADDRESS_PLACEHOLDER,
  redactSerializedLogLine,
  scrubStreetAddresses,
} from './redaction.js';

/**
 * One decision per residual form left over from the M1-03 fuzzing rounds (M1-11, card AC 1; design
 * §3.1). Inputs are invented or public buildings, from the research's probe table
 * (docs/research/M1-11-redaction-residuals.md §2.1). "Caught" rows assert the whole address goes;
 * `documents (accepted: …)` rows pin the current output of a form the design chose not to catch, so a
 * change to it is a decision, not an accident.
 *
 * Performance decision (card AC 3): no log-line size cap and no millisecond target. The bare-number
 * and bill-number floods, and the near misses of every rule added here, are held to counted linear
 * work and calibrated relative CPU time by the M2-20 tests ("adversarial" cases in
 * `redaction.test.ts`, round 2 §7 in `redaction.round2.acceptance.test.ts`); their milliseconds
 * stay visible in `just bench-logging`.
 */

const PLACEHOLDER = REDACTED_ADDRESS_PLACEHOLDER;

/** A pino-shaped line whose `msg` is JSON text holding `note`: what double serialisation logs. */
function doubleSerializedLine(note: string): string {
  return `${JSON.stringify({ level: 30, msg: JSON.stringify({ note }) })}\n`;
}

/** The `note` inside the `msg` of a redacted double-serialised line. */
function noteAfterRedaction(note: string): unknown {
  const redacted: unknown = JSON.parse(redactSerializedLogLine(doubleSerializedLine(note)));
  if (typeof redacted !== 'object' || redacted === null || !('msg' in redacted)) {
    throw new Error('redacted line has no msg');
  }
  const inner: unknown = JSON.parse(String(redacted.msg));
  return typeof inner === 'object' && inner !== null && 'note' in inner ? inner.note : undefined;
}

describe('residual #1: all-lowercase typeless street', () => {
  it.each([
    ['lives at 1600 pennsylvania, washington, dc 20500 ok', `lives at ${PLACEHOLDER} ok`],
    ['failed for 350 fifth, new york, ny 10118', `failed for ${PLACEHOLDER}`],
  ])(
    'caught when a comma-set city and a lowercase state and ZIP confirm it: %j',
    (text, expected) => {
      expect(scrubStreetAddresses(text)).toBe(expected);
    },
  );

  it.each(['address was 1600 pennsylvania washington dc', '1600 pennsylvania 20500'])(
    'documents (accepted: without commas and a ZIP it reads as prose, "processed 1600 records 20500 ms"): %j stays',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(text);
    },
  );

  it.each([
    '3 times, then gave up, in 30000 ms',
    'gave up after 3 times, then, in 30000 ms',
    'fetched 7 pages, ok, in 20500 ms',
    'checked 100 items, in progress, in 12345',
    'loaded 3 rows, de, in 19901',
    '4 attempts, in 30000 ms',
    'took 7 tries, ok, in 20500 ms',
    'took 7 tries, ok, in 20500 KiB',
    'took 7 tries, ok, in 20500%',
    'took 7 tries, ok, in 20500',
    'fetched 7 new pages, ok, in 20500',
    'fetched 7 legislators, ok, in 20500',
    'loaded 12 sponsorships, done, in 20500',
    'resolved 5 districts, upper, in 18001',
    'fetched 7 pages, ok, in 20500 milliseconds',
    'took 7 hops, ok, in 20500 KB',
  ])(
    'keeps the timing or progress line %j (fix pass: a log count noun leads, or a unit follows the "ZIP")',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(text);
    },
  );

  it('documents (accepted known cost): a count noun off the stoplist and a bare five-digit number still read as a confirmed typeless street', () => {
    expect(scrubStreetAddresses('took 7 hops, ok, in 20500')).toBe(`took ${PLACEHOLDER}`);
  });

  it('still catches a lowercase typeless address followed by ordinary text', () => {
    expect(scrubStreetAddresses('1600 pennsylvania, washington, dc 20500 then retried')).toBe(
      `${PLACEHOLDER} then retried`,
    );
  });
});

describe('residual #2: lowercase Run/Way street without state and ZIP', () => {
  it.each([
    'at 1234 deer run',
    'at 1234 deer run, carmel',
    '1234 deer run, Carmel',
    'moved to 55 sunset way today',
  ])(
    'documents (accepted: lowercase everyday-word types read as log prose, "57 votes needed to run"): %j stays',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(text);
    },
  );

  it.each([
    ['moved to 55 Sunset Way today', `moved to ${PLACEHOLDER} today`],
    ['55 sunset way, carmel, in 46032', PLACEHOLDER],
  ])('contrast, already caught: capitalised, or with state and ZIP: %j', (text, expected) => {
    expect(scrubStreetAddresses(text)).toBe(expected);
  });
});

describe('residual #3: spelled-out house number', () => {
  it.each([
    'One Hundred Main Street',
    'Twelve Oak St, Carmel, IN 46032',
    'one Main St',
    'sixteen hundred pennsylvania avenue, washington, dc 20500',
  ])(
    'caught with a distinctive street type (lowercase number: capitalised name or state + ZIP): %j',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
    },
  );

  it.each([
    'found one district in St. Joseph County',
    'expected one current holder for Dr. Smith',
    'one of the cosponsors is Dr. Jane Doe',
    'sixteen hundred pennsylvania avenue',
  ])(
    'documents (accepted, final pass: a lowercase number word before a lowercase street needs a state and ZIP, because it reads as prose): %j stays',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(text);
    },
  );

  it('keeps the text around a caught spelled-number address', () => {
    expect(scrubStreetAddresses('lookup failed for Twenty-One W Ohio St (retrying)')).toBe(
      `lookup failed for ${PLACEHOLDER} (retrying)`,
    );
  });

  it.each(['One Microsoft Way', 'One Big Beautiful Bill Act', 'Twenty-First Century Highway Act'])(
    'documents (accepted: an everyday-word type or no type is ordinary prose and title text): %j stays',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(text);
    },
  );
});

describe('residual #4: triple percent-encoding', () => {
  it('documents (accepted: a third decoding round costs a third more scan work and needs three separate encode steps): pinned by the round-2 test', () => {
    // Not duplicated here: `redaction.round2.acceptance.test.ts` §7 ("percent-encoding nested past
    // the 2-round cap is left unmatched") holds the triple-encoded form byte for byte.
    const doubleEncoded = encodeURIComponent(encodeURIComponent('200 W Washington St'));
    expect(scrubStreetAddresses(`q=${doubleEncoded}`)).toBe(`q=${PLACEHOLDER}`);
  });
});

describe('residual #5: military PSC/CMR/Unit … APO/FPO/DPO', () => {
  it.each([
    'PSC 1234 Box 56, APO AE 09012',
    'PSC 1234, Box 56 APO, AE 09012',
    'Unit 1234 Box 5, APO AP 96202',
    'CMR 420 Box 99 APO AE 09100',
    'USS Fakeship, FPO AA 34090',
  ])('caught, anchored on the post office, its AA/AE/AP and a ZIP: %j', (text) => {
    expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
  });

  it.each(['psc 1234 box 56, apo ae 09012', 'APO AE 09012'])(
    'caught in any case and without a lead: %j',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
    },
  );

  it.each(['Unit 1234 Box 5', 'Unit 5', 'PSC 1234'])(
    'keeps %j: without the APO/FPO/DPO anchor it is ordinary log text',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(text);
    },
  );
});

describe('residual #6: city of more than three words', () => {
  it.each([
    '200 W Washington St, Fort Wayne North Ridge Heights, IN 46808',
    '100 Main St, Port Saint Lucie West Park, FL 34952',
  ])('caught when a capitalised state and a ZIP follow: %j', (text) => {
    expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
  });

  it('documents (accepted: an unconfirmed run that long would swallow the prose after an address): the words past the third stay', () => {
    expect(scrubStreetAddresses('100 Main St, Old Fort Wayne Heights')).toBe(
      `${PLACEHOLDER} Heights`,
    );
  });
});

describe('residual #7: escaped line break between street and city', () => {
  it.each([
    String.raw`200 W Washington St\nIndianapolis, IN 46204`,
    String.raw`200 W Washington St\\nIndianapolis, IN 46204`,
  ])(
    'caught in a normalised view when a capitalised state and a ZIP follow the city: %j',
    (text) => {
      expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
    },
  );

  it('caught through the log hook when the address was serialised twice', () => {
    expect(noteAfterRedaction('200 W Washington St\nIndianapolis, IN 46204')).toBe(PLACEHOLDER);
  });

  it('documents (accepted: a bare city after an escaped break usually begins another field): the city stays', () => {
    expect(scrubStreetAddresses(String.raw`200 W Washington St\nIndianapolis`)).toBe(
      String.raw`${PLACEHOLDER}\nIndianapolis`,
    );
    expect(noteAfterRedaction('200 W Washington St\nIndianapolis')).toBe(
      `${PLACEHOLDER}\nIndianapolis`,
    );
  });

  it('keeps a city, state and ZIP standing alone byte-identical', () => {
    expect(scrubStreetAddresses('Indianapolis, IN 46204')).toBe('Indianapolis, IN 46204');
  });
});
