import { describe, expect, it } from 'vitest';
import { createLogger } from './create-logger.js';
import {
  REDACTED_ADDRESS_PLACEHOLDER,
  redactSerializedLogLine,
  scrubStreetAddresses,
} from './redaction.js';

/**
 * Tester round 2 for M1-03, narrowly scoped to the address-redaction fix delivered in the fix pass
 * (commits 5a78756, 87f44e6). Independent of the implementer's own tests: derived from the AC
 * ("Logger never emits ... a value matching a street-address pattern"), the fix-pass log's own
 * "deliberately unmatched" list, and the implementer's "fuzz next" pointers, fuzzing beyond the
 * vector table in `redaction.test.ts` (not duplicated here). Every `DEFECT CHECK` below asserts the
 * *correct* behaviour and is left red on purpose; every `documents (not a new defect)` test pins
 * behaviour the fix-pass log already declares deliberate, so it is a regression guard, not a defect.
 */

const PLACEHOLDER = REDACTED_ADDRESS_PLACEHOLDER;
/** Above this, a 256 KiB scan is a performance defect per the round-2 brief. */
const PERFORMANCE_DEFECT_THRESHOLD_MS = 200;

// ---------------------------------------------------------------------------------------------
// 1. JSON-escaped newlines in double-serialised strings
// ---------------------------------------------------------------------------------------------

/**
 * Simulates a real double-serialisation bug: something upstream `JSON.stringify`s an object whose
 * field holds an address with a real newline, and that JSON *text* is then logged as the `msg` of a
 * pino call, so pino's own `JSON.stringify` escapes it a second time. `redactSerializedLogLine`
 * parses the outer JSON once (undoing one layer), leaving `innerJson`'s escaped newline as a
 * literal two-character `\n` (backslash, then "n") rather than a real newline — the scrubber's
 * `\s+` does not match that.
 */
function doubleSerializedLogLine(note: string): {
  readonly line: string;
  readonly innerJson: string;
} {
  const innerJson = JSON.stringify({ note });
  return { line: `${JSON.stringify({ level: 30, msg: innerJson })}\n`, innerJson };
}

describe('round 2 §1 — JSON-escaped newlines in double-serialised strings', () => {
  it('documents (not a new defect): a split exactly at the city boundary redacts the street and leaves only the bare city/state/ZIP tail — consistent with "Indianapolis, IN 46204" already being kept byte-identical on its own', () => {
    const { line, innerJson } = doubleSerializedLogLine(
      '200 W Washington St\nIndianapolis, IN 46204',
    );
    const expectedInnerJson = innerJson.replace('200 W Washington St', PLACEHOLDER);
    expect(JSON.parse(redactSerializedLogLine(line))).toEqual({
      level: 30,
      msg: expectedInnerJson,
    });
  });

  it('DEFECT CHECK (major): a split between the street name and its suffix leaks the whole address ("200 W Washington" / "St, Indianapolis, IN 46204")', () => {
    const { line } = doubleSerializedLogLine('200 W Washington\nSt, Indianapolis, IN 46204');
    const { msg } = JSON.parse(redactSerializedLogLine(line)) as { msg: string };
    expect(msg).not.toContain('Washington');
  });

  it('DEFECT CHECK (major): a split between the house number and the street name leaks the whole address ("200" / "W Washington St, Indianapolis, IN 46204")', () => {
    const { line } = doubleSerializedLogLine('200\nW Washington St, Indianapolis, IN 46204');
    const { msg } = JSON.parse(redactSerializedLogLine(line)) as { msg: string };
    expect(msg).not.toContain('Washington');
  });

  it('DEFECT CHECK (major): a split inside a county-grid address leaks it whole ("1234 N 600" / "E, Lafayette")', () => {
    const { line } = doubleSerializedLogLine('1234 N 600\nE, Lafayette');
    const { msg } = JSON.parse(redactSerializedLogLine(line)) as { msg: string };
    expect(msg).not.toContain('Lafayette');
  });

  it('DEFECT CHECK (major): a split inside a Fort Wayne federal-building address leaks it whole ("715 S Calhoun" / "St, Fort Wayne, IN 46802")', () => {
    const { line } = doubleSerializedLogLine('715 S Calhoun\nSt, Fort Wayne, IN 46802');
    const { msg } = JSON.parse(redactSerializedLogLine(line)) as { msg: string };
    expect(msg).not.toContain('Calhoun');
  });
});

// ---------------------------------------------------------------------------------------------
// 2. HTML entities between address parts
// ---------------------------------------------------------------------------------------------

describe('round 2 §2 — HTML entities between address parts', () => {
  it('DEFECT CHECK (major): "&nbsp;" standing in for every space leaks a full Indianapolis address', () => {
    const text = '200&nbsp;W&nbsp;Washington&nbsp;St,&nbsp;Indianapolis,&nbsp;IN&nbsp;46204';
    expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
  });

  it('DEFECT CHECK (major): "&nbsp;" leaks a full Fort Wayne federal-building address', () => {
    const text = '715&nbsp;S&nbsp;Calhoun&nbsp;St,&nbsp;Fort&nbsp;Wayne,&nbsp;IN&nbsp;46802';
    expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
  });

  it('DEFECT CHECK (major): the numeric HTML entity "&#32;" standing in for space also leaks the address', () => {
    const text = '200&#32;W&#32;Washington&#32;St';
    expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
  });

  it('"&amp;" between address-like fields (not a genuine space substitute) only leaks the bare tail, matching the accepted city/state/ZIP gap — not counted as a new defect', () => {
    const text = '200 W Washington St&amp;Indianapolis&amp;IN&amp;46204';
    // The street itself is still caught because the locality is optional; only the un-separated
    // tail after it survives, the same accepted gap as §1's natural-boundary case.
    expect(scrubStreetAddresses(text)).toBe(`${PLACEHOLDER}&amp;Indianapolis&amp;IN&amp;46204`);
  });
});

// ---------------------------------------------------------------------------------------------
// 3. %uXXXX legacy encoding
// ---------------------------------------------------------------------------------------------

describe('round 2 §3 — %uXXXX legacy (IE/escape()) encoding', () => {
  it('DEFECT CHECK (minor): a %uXXXX-encoded address is not decoded and so is not redacted', () => {
    const text =
      '200%u0020W%u0020Washington%u0020St%u002C%u0020Indianapolis%u002C%u0020IN%u002046204';
    expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
  });
});

// ---------------------------------------------------------------------------------------------
// 4. Prefix/suffix adjacency traps
// ---------------------------------------------------------------------------------------------

describe('round 2 §4 — name-suffix / word adjacency traps against the legislative-number-prefix guard', () => {
  /**
   * `HOUSE_NUMBER_START` refuses to start a house number right after a legislative-number prefix
   * (so "SR 37" and "Bill 1001" are not misread as addresses). "SR" and "Bill" are also, respectively,
   * an extremely common name suffix and an extremely common first name, so the guard fires on them
   * too and suppresses a real, adjacent street address.
   */
  it.each([
    ['bare, no name', 'Sr 5 Main St', `Sr ${PLACEHOLDER}`],
    ['after a surname', 'Smith Sr 5 Main St', `Smith Sr ${PLACEHOLDER}`],
    [
      'a full Indianapolis address after a name',
      'John Smith Sr 200 W Washington St, Indianapolis, IN 46204',
      `John Smith Sr ${PLACEHOLDER}`,
    ],
    ['all lower case', 'smith sr 5 main st', `smith sr ${PLACEHOLDER}`],
    [
      'all caps, no commas',
      'JOHN SMITH SR 200 W WASHINGTON ST INDIANAPOLIS IN 46204',
      `JOHN SMITH SR ${PLACEHOLDER}`,
    ],
  ])(
    'DEFECT CHECK (major): "Sr" %s blocks redaction of the address that follows it',
    (_form, text, expected) => {
      expect(scrubStreetAddresses(text)).toBe(expected);
    },
  );

  it('a comma after "Sr" is enough to disambiguate it from the guard (contrast case, already correct)', () => {
    expect(scrubStreetAddresses('Smith Sr, 5 Main St')).toBe(`Smith Sr, ${PLACEHOLDER}`);
  });

  it.each([
    ['bare', 'Bill 5 Main St', `Bill ${PLACEHOLDER}`],
    [
      'a full Indianapolis address after the name',
      'Contact Bill 200 W Washington St, Indianapolis, IN 46204',
      `Contact Bill ${PLACEHOLDER}`,
    ],
    ['lower case', 'bill 5 Main St', `bill ${PLACEHOLDER}`],
  ])(
    'DEFECT CHECK (major): "Bill" as a first name %s blocks redaction of the address that follows it',
    (_form, text, expected) => {
      expect(scrubStreetAddresses(text)).toBe(expected);
    },
  );

  it.each([
    ['a surname', 'Law 5 Main St', `Law ${PLACEHOLDER}`],
    ['an ordinary word', 'Vote 5 Main St', `Vote ${PLACEHOLDER}`],
    ['an ordinary word', 'Call 5 Main St', `Call ${PLACEHOLDER}`],
    ['a numbering word with its period', 'No. 5 Main St', `No. ${PLACEHOLDER}`],
  ])(
    'DEFECT CHECK (minor): the legislative-prefix word "%s" (%j) blocks redaction when it happens to precede a house number — same root cause as the Sr/Bill majors, less likely to occur in practice',
    (_kind, text, expected) => {
      expect(scrubStreetAddresses(text)).toBe(expected);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// 5. Very large lines — performance
// ---------------------------------------------------------------------------------------------

describe('round 2 §5 — very large lines (performance)', () => {
  /** A realistic mix of operational log noise with a handful of addresses folded in. */
  function buildMixedLogText(targetBytes: number): string {
    const filler =
      'Processed HB 1001 - committee referral to Ways and Means; roll call 119-2-00244 recorded ' +
      '57-41 in favor; district IN-CD-07 turnout steady; GEOID 18097 confirmed; timestamp ' +
      '2026-09-26T00:00:00Z; ingest federal:bills:119 watermark advanced. ';
    const addresses = [
      '200 W Washington St, Indianapolis, IN 46204. ',
      '715 S Calhoun St, Fort Wayne, IN 46802. ',
      '1 Monument Cir. ',
      '1234 N 600 E, Lafayette. ',
      '100 N Senate Ave, Suite 300, Indianapolis, IN 46204-2213. ',
    ] as const;
    let text = '';
    let iteration = 0;
    while (Buffer.byteLength(text, 'utf8') < targetBytes) {
      text += filler;
      if (iteration % 7 === 0) {
        text += addresses[Math.floor(iteration / 7) % addresses.length];
      }
      iteration += 1;
    }
    return text;
  }

  it.each([
    ['64 KiB', 64 * 1_024],
    ['256 KiB', 256 * 1_024],
  ])(
    'redacts every address in %s of mixed text within the performance budget',
    (_label, targetBytes) => {
      const text = buildMixedLogText(targetBytes);
      const startedAt = performance.now();
      const result = scrubStreetAddresses(text);
      const elapsedMs = performance.now() - startedAt;
      expect(result).not.toContain('Washington');
      expect(result).not.toContain('Calhoun');
      expect(result).toContain(PLACEHOLDER);
      // Flagged as a performance defect (not a leak) if this ever regresses past budget.
      expect(elapsedMs).toBeLessThan(PERFORMANCE_DEFECT_THRESHOLD_MS);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// 6. Indiana-realistic forms (public buildings only, never a residence)
// ---------------------------------------------------------------------------------------------

describe('round 2 §6 — Indiana-realistic forms (public buildings only)', () => {
  it.each([
    ['dotted abbreviations', '200 W. Washington St., Indianapolis, IN 46204'],
    ['a # unit with no comma before it', '200 W Washington St #201'],
    ['a short distinctive-suffix address with no tail at all', '1 Monument Cir'],
    ['a Fort Wayne federal building', '715 S Calhoun St, Fort Wayne, IN 46802'],
    ['a county-road grid with a city and no state/ZIP', '1234 N 600 E, Lafayette'],
    ['the all-caps USPS form with no punctuation', '200 W WASHINGTON ST INDIANAPOLIS IN 46204'],
  ])('fully redacts %s: %j', (_form, text) => {
    expect(scrubStreetAddresses(text)).toBe(PLACEHOLDER);
  });

  it.each([
    ['a street intersection with no house number', 'SR 37 & E 96th St'],
    ['an interstate exit number (not a street address)', 'I-465 exit 14'],
  ])('correctly leaves %s untouched: %j', (_form, text) => {
    expect(scrubStreetAddresses(text)).toBe(text);
  });

  it('documents (not a new defect, per the fix-pass note "typeless streets only with a capitalised state and ZIP"): a typeless street with nothing to confirm it is left untouched even when it names a public building', () => {
    expect(scrubStreetAddresses('Statehouse, 200 W Washington')).toBe(
      'Statehouse, 200 W Washington',
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 7. Pathological inputs
// ---------------------------------------------------------------------------------------------

describe('round 2 §7 — pathological inputs', () => {
  it('a 64 KiB string of only digits does not throw and returns unchanged, quickly', () => {
    const text = '7'.repeat(64 * 1_024);
    const startedAt = performance.now();
    expect(() => scrubStreetAddresses(text)).not.toThrow();
    expect(scrubStreetAddresses(text)).toBe(text);
    expect(performance.now() - startedAt).toBeLessThan(PERFORMANCE_DEFECT_THRESHOLD_MS);
  });

  it('a line of 10,000 "%" characters does not throw and returns unchanged, quickly', () => {
    const text = '%'.repeat(10_000);
    const startedAt = performance.now();
    const result = scrubStreetAddresses(text);
    expect(result).toBe(text);
    expect(performance.now() - startedAt).toBeLessThan(PERFORMANCE_DEFECT_THRESHOLD_MS);
  });

  it('documents (not a new defect, per the fix-pass note "deliberately unmatched: ... triple encoding"): percent-encoding nested past the 2-round cap is left unmatched, and 50 rounds of nesting never throws or hangs', () => {
    let tripleEncoded = '200 W Washington St, Indianapolis, IN 46204';
    for (let round = 0; round < 3; round += 1) {
      tripleEncoded = encodeURIComponent(tripleEncoded);
    }
    // Exactly at the cap (2 rounds) is already covered by the "double-encoded" vector in
    // redaction.test.ts and does redact; one round past it (triple) is the documented gap.
    expect(scrubStreetAddresses(tripleEncoded)).toBe(tripleEncoded);

    let deeplyNested = '200 W Washington St, Indianapolis, IN 46204';
    for (let round = 0; round < 50; round += 1) {
      deeplyNested = encodeURIComponent(deeplyNested);
    }
    const startedAt = performance.now();
    expect(() => scrubStreetAddresses(deeplyNested)).not.toThrow();
    expect(performance.now() - startedAt).toBeLessThan(PERFORMANCE_DEFECT_THRESHOLD_MS);
  });

  it('redacts an address inside a URL path segment', () => {
    expect(scrubStreetAddresses('GET /addresses/200%20W%20Washington%20St/details')).toBe(
      `GET /addresses/${PLACEHOLDER}/details`,
    );
  });

  it('redacts an address inside a URL query value (contrast with the path-segment form above)', () => {
    expect(scrubStreetAddresses('GET /lookup?addr=200%20W%20Washington%20St&x=1')).toBe(
      `GET /lookup?addr=${PLACEHOLDER}&x=1`,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 8. Negatives that must survive intact
// ---------------------------------------------------------------------------------------------

describe('round 2 §8 — negatives: every identifier form the app logs must survive intact', () => {
  it.each([
    ['bill id', 'HB 1001'],
    ['federal bill id, dotted', 'H.R. 1234'],
    ['federal joint resolution id', 'S.J.Res. 5'],
    ['roll call source id', '119-2-00244'],
    ['congressional district code', 'IN-CD-07'],
    ['state house district code', 'IN-HD-100'],
    ['GEOID', '18097'],
    ['session name', '2026 Regular Session'],
    ['vote tally', '57-41'],
    ['ISO timestamp', '2026-09-26T00:00:00Z'],
    ['UUID', '12345678-1234-4234-8234-123456789012'],
    ['SHA-256 hash', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'],
    ['ingest_runs scope', 'federal:bills:119'],
    [
      'api.congress.gov URL with numbers',
      'https://api.congress.gov/v3/bill/119/hr/1234/actions?format=json',
    ],
    [
      'senate.gov URL with numbers',
      'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.xml',
    ],
    ['roll-call voter name with a single-letter suffix', 'Walker G'],
    ['roll-call voter name with dotted initials', 'Ford J.D.'],
  ])('keeps a %s byte-identical: %j', (_kind, text) => {
    expect(scrubStreetAddresses(text)).toBe(text);
  });

  it('keeps a composite operational line with many identifiers side by side byte-identical', () => {
    const text =
      'HB 1001 passed 57-41; roll call 119-2-00244; district IN-CD-07; GEOID 18097; ' +
      'session 2026 Regular Session; ingest federal:bills:119 at 2026-09-26T00:00:00Z; ' +
      'voters Walker G and Ford J.D.';
    expect(scrubStreetAddresses(text)).toBe(text);
  });
});

// ---------------------------------------------------------------------------------------------
// Integration: does a found defect reach a real logger's sink end to end?
// ---------------------------------------------------------------------------------------------

/** Captures every write() call as a UTF-8 string, mirroring create-logger.test.ts's own helper. */
function createCapturingDestination(): {
  readonly write: (chunk: string) => boolean;
  lines(): readonly string[];
} {
  const chunks: string[] = [];
  return {
    write: (chunk: string): boolean => {
      chunks.push(chunk);
      return true;
    },
    lines: (): readonly string[] =>
      chunks
        .join('')
        .split('\n')
        .filter((line) => line.length > 0),
  };
}

describe('round 2 integration — a found defect through a real createLogger instance', () => {
  it('DEFECT CHECK (major): the "Sr" adjacency trap reaches a real logger sink unredacted', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination });
    logger.info('Contact: John Smith Sr 200 W Washington St, Indianapolis, IN 46204');
    const [line] = destination.lines();
    const record = JSON.parse(line ?? '{}') as { msg?: unknown };
    expect(String(record.msg)).not.toContain('Washington');
  });

  it('DEFECT CHECK (major): the "&nbsp;"-joined address reaches a real logger sink unredacted', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination });
    logger.info(
      { note: '200&nbsp;W&nbsp;Washington&nbsp;St,&nbsp;Indianapolis,&nbsp;IN&nbsp;46204' },
      'scraped',
    );
    const [line] = destination.lines();
    const record = JSON.parse(line ?? '{}') as { note?: unknown };
    expect(String(record.note)).not.toContain('Washington');
  });
});
