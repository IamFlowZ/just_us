import { describe, expect, it } from 'vitest';
import {
  isLocationKey,
  MAX_REDACTION_DEPTH,
  REDACTED_ADDRESS_PLACEHOLDER,
  REDACTED_DEPTH_PLACEHOLDER,
  redactLogRecord,
  redactSerializedLogLine,
  STREET_ADDRESS_PATTERN,
  scrubStreetAddresses,
} from './redaction.js';
import { assertLinearScrub, measureWork } from './testing/linear-work.js';
import { normalisedViews } from './text-normalisation.js';

/** Real strings the system will see (docs/research), per the design's §3.4 vector table. */
const FULLY_REDACTED = [
  '200 W Washington St, Indianapolis, IN 46204',
  '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204',
  '100 MAIN ST, NASHVILLE, IN, 47448',
  '101 w ohio st',
  'PO Box 7083, Indianapolis, IN 46207',
  '1600 Pennsylvania Avenue Apt 2',
  '100 N Senate Ave, Suite 300, Indianapolis, IN 46204-2213',
] as const;

const KEPT_BYTE_IDENTICAL = [
  '119th Congress',
  'HB 1032 - Smaltz - 3rd Reading',
  'Roll Call 28: Bill Passed',
  'vote_menu_119_2.xml',
  'S391',
  'IN-CD-07',
  '2026-09-26T00:00:00Z',
  '5000 requests per hour',
  'On the Cloture Motion S.Amdt. 4308 to H.R. 6644',
  '303 Hart Senate Office Building',
  'Indianapolis, IN 46204',
  'GET https://api.congress.gov/v3/member/congress/119/IN?format=json',
  'failed after 4 attempts (max-attempts); last: HTTP 503, Retry-After 30000 ms',
] as const;

const NO_BREAK_SPACE = String.fromCharCode(0xa0);

/**
 * Vector table: each row is one address form and must be replaced whole. Real strings from
 * docs/research where they exist (the Census test addresses and echoes); the rest follow Indiana
 * addressing (county grids, state roads, rural routes) with made-up numbers and names.
 */
const ADDRESS_VECTORS: readonly (readonly [form: string, text: string])[] = [
  // Case, directionals, and the city/state/ZIP tail
  ['title case with city, state and ZIP', '200 W Washington St, Indianapolis, IN 46204'],
  ['Census echo in capitals, comma before the ZIP', '200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204'],
  ['lower case with no tail', '101 w ohio st'],
  ['lower case with a ZIP-confirmed tail', '101 w ohio st, indianapolis, in 46204'],
  ['mixed case', '2405 n WELLS St, Fort wayne, In 46808'],
  ['post-directional with city, state and ZIP', '1600 Pennsylvania Ave NW, Washington, DC 20500'],
  ['post-directional in capitals', '1600 PENNSYLVANIA AVE NW'],
  ['post-directional in lower case with a tail', '1600 pennsylvania ave nw, washington, dc 20500'],
  ['post-directional then a unit', '500 Main St NW Apt 2'],
  ['dotted directional and street type', '3500 N. Keystone Ave., Indianapolis, Indiana 46205'],
  ['dotted two-letter directional', '1 N.E. Main St'],
  ['spelled-out direction used as the name', '12 Northwest Blvd'],
  ['five-word street name', '1402 N Dr Martin Luther King Jr St'],
  ['typo in the street type and a wrong ZIP', '200 W Washingtn Street, Indianapolis, IN 46201'],
  ['spelled-out state and no ZIP', '1000 Main St, Indiana'],
  ['state code and no ZIP', '100 Main St, Indianapolis, IN'],
  ['state code only', '200 W Washington St, IN'],
  ['neighbouring state spelled out', '1 Main St, Chicago, Illinois 60601'],
  ['neighbouring state as a code', '1 Main St, Louisville, KY 40202'],
  ['country after the ZIP', '200 W Washington St, Indianapolis, IN 46204, USA'],
  ['accented street name', '123 Peña St'],
  // Distinctive street types
  ['Avenue spelled out', '1600 Pennsylvania Avenue'],
  ['Blvd', '410 Lakeshore Blvd'],
  ['Rd', '8 County Line Rd'],
  ['Dr', '75 Sunset Dr'],
  ['Ln', '19 Maple Ln'],
  ['Ct', '3 Cedar Ct'],
  ['Pl', '25 Pleasant Pl'],
  ['Pkwy', '1600 Amphitheatre Pkwy'],
  ['Hwy after a name', '900 Old Hwy'],
  ['Trl', '6 Timber Trl'],
  ['Cir with a # unit', '10 Monument Cir #300'],
  ['Ter', '8 Sycamore Ter'],
  ['Terrace', '14 Garden Terrace'],
  ['Sq', '44 Holly Sq'],
  // Everyday-word street types
  ['Run, capitalised', '1234 Deer Run'],
  ['Pass with a tail', '5 Mountain Pass, Nashville, IN 47448'],
  ['Loop', '88 Lakeview Loop'],
  ['Trail in capitals', '321 OAK TRAIL'],
  ['Way', '77 Hickory Way'],
  ['Pike', '12 Pleasant Pike'],
  ['Road, capitalised', '42 Mill Road'],
  ['Run in lower case, confirmed by a state and ZIP', '1234 deer run, carmel, in 46032'],
  ['Way in lower case before a capitalised state', '4 elm way, zionsville IN 46077'],
  // Numbered routes and county grids
  ['State Road', '1234 State Road 37'],
  ['State Road with a pre-directional and a tail', '1234 N State Road 37, Martinsville, IN 46151'],
  ['Old State Road', '1234 Old State Road 37'],
  ['US route with a hyphen', '12 N US-31'],
  ['US Highway with a post-directional and a tail', '4500 US Highway 31 S, Greenwood, IN 46143'],
  ['SR after a pre-directional', '5678 E SR 64'],
  ['SR with a post-directional', '1234 SR 37 N'],
  ['SR with a hyphen', '1234 SR-37'],
  ['dotted S.R.', '2560 E. S.R. 44'],
  ['bare SR confirmed by a state and ZIP', '1234 SR 37, Martinsville, IN 46151'],
  ['County Road grid', '1234 N County Road 500 W'],
  ['CR grid', '1234 E CR 200 S'],
  ['county grid with a tail', '7890 N 500 W, Greenfield, IN 46140'],
  // Units
  ['Suite after a comma, ZIP+4', '100 N Senate Ave, Suite 300, Indianapolis, IN 46204-2213'],
  ['Apt with a letter', '5500 E 71st St Apt 12B'],
  ['Apartment spelled out', '1600 Pennsylvania Avenue Apartment 2'],
  ['Ste', '1 Main St Ste 5'],
  ['ordinal floor', '20 N Meridian St, 3rd Floor, Indianapolis, IN 46204'],
  ['Fl', '20 N Meridian St Fl 3'],
  ['Rm', '200 W Washington St Rm 220'],
  ['Lot', '400 Ohio Pike Lot 14'],
  ['building and unit', '9 Elm Ct, Bldg 3 Unit B'],
  ['trailer', '250 E Main St Trlr 7'],
  // House numbers
  ['fractional house number', '123 1/2 Main St'],
  ['house number range', '123-125 E Market St'],
  ['house number with a letter', '1234A Main St'],
  // PO boxes and rural routes
  ['PO Box with a tail', 'PO Box 7083, Indianapolis, IN 46207'],
  ['dotted P.O. Box', 'P.O. Box 123'],
  ['lower-case po box with a tail', 'p.o. box 55, carmel, in 46032'],
  ['Post Office Box', 'Post Office Box 9, Muncie, IN 47308'],
  ['rural route with a box', 'RR 2 Box 14'],
  ['dotted rural route with a tail', 'R.R. 2, Box 14, Spencer, IN 47460'],
  ['Rural Route spelled out', 'Rural Route 3'],
  ['highway contract route', 'HC 1 Box 5'],
  // No street type
  ['no street type, confirmed by a state and ZIP', '200 W Washington, Indianapolis, IN 46204'],
  // Spacing and line breaks
  ['extra spaces between every part', '200   W   Washington   St,   Indianapolis,   IN   46204'],
  ['tabs between words', '200\tW\tWashington\tSt'],
  ['city on the next line', '200 W Washington St\nIndianapolis, IN 46204'],
  ['unit and city on their own lines', '200 W Washington St\nApt 2\nIndianapolis, IN 46204'],
  ['CRLF line break', '200 W Washington St\r\nIndianapolis, IN 46204'],
  ['no commas at all', '200 W Washington St Indianapolis IN 46204'],
  ['lower case and no commas', '200 w washington st indianapolis in 46204'],
  ['non-breaking space before the unit', `1 Main St${NO_BREAK_SPACE}Apt 4`],
  // Encodings
  ['%20-encoded', '200%20W%20Washington%20St%2C%20Indianapolis%2C%20IN%2046204'],
  ['form-encoded', '200+W+Washington+St%2C+Indianapolis%2C+IN+46204'],
  ['double-encoded', '200%2520W%2520Washington%2520St%252C%2520Indianapolis'],
  ['encoded accented name', '123 Pe%C3%B1a St'],
  ['structured query fields', '200 W Washington St&city=Indianapolis&state=IN&zip=46204'],
  // HTML character references
  [
    '&nbsp; for every space',
    '200&nbsp;W&nbsp;Washington&nbsp;St,&nbsp;Indianapolis,&nbsp;IN&nbsp;46204',
  ],
  [
    '&nbsp; in a Fort Wayne address',
    '715&nbsp;S&nbsp;Calhoun&nbsp;St,&nbsp;Fort&nbsp;Wayne,&nbsp;IN&nbsp;46802',
  ],
  ['decimal references for spaces', '200&#32;W&#32;Washington&#32;St'],
  ['decimal no-break spaces', '715&#160;S&#160;Calhoun&#160;St'],
  ['hexadecimal references', '100&#x20;N&#x20;Senate&#x20;Ave&#x2C;&#x20;Indianapolis'],
  ['referenced periods and commas', '1 N&#46;E&#46; Main St&#44; Indianapolis&comma; IN 46204'],
  ['an escaped &nbsp; (two rounds)', '200&amp;nbsp;W&amp;nbsp;Washington&amp;nbsp;St'],
  [
    'escaped structured query fields',
    '200 W Washington St&amp;city=Indianapolis&amp;state=IN&amp;zip=46204',
  ],
  // Legacy %uXXXX escapes (JavaScript's escape())
  [
    '%uXXXX for every space and comma',
    '200%u0020W%u0020Washington%u0020St%u002C%u0020Indianapolis%u002C%u0020IN%u002046204',
  ],
  ['%uXXXX accented name', '123 Pe%u00F1a St'],
  // JSON-escaped whitespace between the parts of a street (a string serialised twice)
  [
    'escaped line break between the name and the type',
    '200 W Washington\\nSt, Indianapolis, IN 46204',
  ],
  ['escaped line break after the house number', '200\\nW Washington St, Indianapolis, IN 46204'],
  ['escaped line break inside a county grid', '1234 N 600\\nE, Lafayette'],
  ['escaped CRLF in a Fort Wayne address', '715 S Calhoun\\r\\nSt, Fort Wayne, IN 46802'],
  ['escaped tabs between every street part', '200\\tW\\tWashington\\tSt'],
  ['escaped twice (two backslashes)', '200 W Washington\\\\nSt'],
  ['escaped line break before a route number', '1234 State Road\\n37'],
  ['escaped line break before a fraction', '123\\n1/2 Main St'],
];

const PLACEHOLDER = REDACTED_ADDRESS_PLACEHOLDER;

/**
 * Scrubs `text` and holds the work to linear bounds without a wall-clock budget (M2-20): the pattern
 * passes, code units scanned and normalisation work are counted exactly; the address pattern's own
 * scan (backtracking inside V8), which cannot be counted, is timed against a linear calibration pass
 * in this process. Returns the scrubbed text. `just bench-logging` prints the milliseconds.
 */
function scrubInLinearWork(text: string): string {
  return assertLinearScrub(scrubStreetAddresses, text);
}

/** Addresses inside other text: only the address goes; punctuation and the rest stay. */
const ADDRESS_IN_CONTEXT_VECTORS: readonly (readonly [
  form: string,
  text: string,
  expected: string,
])[] = [
  [
    'mid-sentence, city without a state',
    'resolving 2405 N Wells St, Fort Wayne',
    `resolving ${PLACEHOLDER}`,
  ],
  [
    'trailing period after the ZIP',
    'Mailed to 200 W Washington St, Indianapolis, IN 46204.',
    `Mailed to ${PLACEHOLDER}.`,
  ],
  ['parentheses', '(1234 Deer Run)', `(${PLACEHOLDER})`],
  ['double quotes', '"101 w ohio st"', `"${PLACEHOLDER}"`],
  ['semicolon', 'at 1 Main St; retrying', `at ${PLACEHOLDER}; retrying`],
  ['exclamation mark', 'Ship to 12 N US-31!', `Ship to ${PLACEHOLDER}!`],
  ['question mark', 'Is it 500 Main St NW Apt 2?', `Is it ${PLACEHOLDER}?`],
  [
    'possessive before the address',
    "geocoding the user's 200 W Washington St",
    `geocoding the user's ${PLACEHOLDER}`,
  ],
  ['two addresses', 'from 1 Main St to 2 Oak Ave', `from ${PLACEHOLDER} to ${PLACEHOLDER}`],
  [
    'lower-case words after a comma stay',
    '1 Main St, which failed',
    `${PLACEHOLDER}, which failed`,
  ],
  [
    'a preposition after the address stays',
    'has 200 W Washington St in it',
    `has ${PLACEHOLDER} in it`,
  ],
  [
    'stack frames after the address stay',
    'Error: boom at 101 W Ohio St\n    at ok (result.ts:1:1)\n    at OK (x.ts:2:2)',
    `Error: boom at ${PLACEHOLDER}\n    at ok (result.ts:1:1)\n    at OK (x.ts:2:2)`,
  ],
  [
    'a Census batch CSV row',
    '"1","200 W Washington St, Indianapolis, IN, 46204","Match","Exact"',
    `"1","${PLACEHOLDER}","Match","Exact"`,
  ],
  [
    'a JSON string',
    '{"matchedAddress":"200 W WASHINGTON ST, INDIANAPOLIS, IN, 46204"}',
    `{"matchedAddress":"${PLACEHOLDER}"}`,
  ],
  [
    'a building with a state and ZIP',
    '303 Hart Senate Office Building, Washington, DC 20510 (office)',
    `${PLACEHOLDER} (office)`,
  ],
  // Street evidence beats a legislative number prefix: the word stays, the address goes
  [
    'after a name ending in Sr',
    'John Smith Sr 200 W Washington St, Indianapolis, IN 46204',
    `John Smith Sr ${PLACEHOLDER}`,
  ],
  ['after Sr with its period', 'John Smith Sr. 5 Main St', `John Smith Sr. ${PLACEHOLDER}`],
  ['after sr in lower case', 'smith sr 5 main st', `smith sr ${PLACEHOLDER}`],
  [
    'after SR in capitals, before an abbreviated type',
    'JOHN SMITH SR 200 W WASHINGTON ST INDIANAPOLIS IN 46204',
    `JOHN SMITH SR ${PLACEHOLDER}`,
  ],
  [
    'after Bill as a first name',
    'Contact Bill 200 W Washington St, Indianapolis, IN 46204',
    `Contact Bill ${PLACEHOLDER}`,
  ],
  ['after bill in lower case', 'bill 5 Main St', `bill ${PLACEHOLDER}`],
  [
    'after Law, Vote and Call',
    'Law 5 Main St; Vote 6 Oak Ave; Call 7 Elm Ct',
    `Law ${PLACEHOLDER}; Vote ${PLACEHOLDER}; Call ${PLACEHOLDER}`,
  ],
  ['after No.', 'No. 5 Main St', `No. ${PLACEHOLDER}`],
  ['after Roll Call, with a pre-direction', 'Roll Call 5 N Main St', `Roll Call ${PLACEHOLDER}`],
  [
    'a capitalised spelled-out type after a prefix',
    'Law 1600 Pennsylvania Avenue',
    `Law ${PLACEHOLDER}`,
  ],
  ['a numbered route after a prefix', 'HB 1234 State Road 37', `HB ${PLACEHOLDER}`],
  ['a county grid after a prefix', 'SB 7890 N 500 W', `SB ${PLACEHOLDER}`],
  [
    'an everyday-word type confirmed by a state and ZIP after a prefix',
    'Bill 1234 Deer Run, Carmel, IN 46032',
    `Bill ${PLACEHOLDER}`,
  ],
  [
    'a typeless street confirmed by a state and ZIP after a prefix',
    'Vote 200 W Washington, Indianapolis, IN 46204',
    `Vote ${PLACEHOLDER}`,
  ],
  // Encoded addresses inside other text: only the encoded characters behind the address go
  ['an HTML table cell', '<td>200&nbsp;W&nbsp;Washington&nbsp;St</td>', `<td>${PLACEHOLDER}</td>`],
  [
    'a double-serialised JSON payload',
    '{"note":"200 W Washington\\nSt, Indianapolis, IN 46204"}',
    `{"note":"${PLACEHOLDER}"}`,
  ],
  [
    'a city after an escaped line break goes when a capitalised state and ZIP confirm it (M1-11)',
    '{"note":"200 W Washington St\\nIndianapolis, IN 46204"}',
    `{"note":"${PLACEHOLDER}"}`,
  ],
  [
    'a bare city after an escaped line break stays (it begins another field)',
    '{"note":"200 W Washington St\\nIndianapolis"}',
    `{"note":"${PLACEHOLDER}\\nIndianapolis"}`,
  ],
  [
    'a unit after an escaped line break stays',
    '{"note":"200 W Washington St\\nApt 2"}',
    `{"note":"${PLACEHOLDER}\\nApt 2"}`,
  ],
  [
    '&amp; between the street and its city',
    '200 W Washington St&amp;Indianapolis&amp;IN&amp;46204',
    `${PLACEHOLDER}&amp;Indianapolis&amp;IN&amp;46204`,
  ],
];

/**
 * Text that must never be touched: identifiers and operational strings the logs rely on for
 * debugging. Quoted from docs/research and the designs where possible.
 */
const NON_ADDRESS_VECTORS: readonly (readonly [kind: string, text: string])[] = [
  // Bill, resolution and amendment identifiers
  ['bill identifier', 'HB 1001'],
  ['bill identifier with author and reading', 'HB 1032 - Smaltz - 3rd Reading'],
  ['bill identifier', 'SB 1'],
  ['resolution identifier', 'HCR 1'],
  ['resolution identifier', 'SJR 2'],
  ['Senate Resolution identifier', 'SR 37'],
  ['session year and Senate Resolution', '2026 SR 37'],
  ['session year and Senate Resolution in a sentence', 'vote for 2026 SR 37 has no bill'],
  ['federal bill identifier', 'H.R. 1234'],
  ['House Clerk bill identifier', 'H R 1234'],
  ['federal bill identifier', 'S. 5'],
  ['federal resolution identifier', 'S. Res. 817'],
  ['federal resolution identifier', 'H.Con.Res. 89'],
  ['amendment identifier', 'S.Amdt. 6776'],
  ['nomination identifier', 'PN961-1'],
  ['vote question', 'On the Cloture Motion S.Amdt. 4308 to H.R. 6644'],
  ['committee report', 'HB 1001 Do Pass'],
  ['committee report in capitals', 'HB 1001 DO PASS AS AMENDED'],
  ['bill identifier and title', 'SB 5 State highway matters'],
  ['public law', 'Public Law 119-21'],
  ['public law', 'P.L. 118-5'],
  ['Indiana Code citation', 'IC 9-21-5-2 Toll Road'],
  // Roll calls and vote counts
  ['roll call', 'Roll Call 123'],
  ['roll call result', 'Roll Call 28: Bill Passed'],
  ['action with a roll call', 'Third reading: passed; Roll Call 123: yeas 57, nays 41'],
  ['House roll number', 'Roll no. 123 Pass'],
  ['vote count', '57-41'],
  ['vote result', 'Nomination Confirmed (50-47)'],
  ['vote tally', 'yeas 49, nays 50'],
  ['vote threshold', '57 votes needed to pass'],
  ['vote count in a sentence', 'passed 57 to 41'],
  // District codes and GEOIDs
  ['district code', 'IN-CD-07'],
  ['district code', 'IN-HD-100'],
  ['district code', 'IN-SD-46'],
  ['district code', 'IN-US-SEN'],
  ['district summary', 'CD 7 / Senate 46 / House 97'],
  ['GEOID', '18097'],
  ['GEOID with a label', 'GEOID 1807'],
  ['Census layer name', '120th Congressional Districts'],
  ['Census layer name', '2026 State Legislative Districts - Upper'],
  // Dates, times and sessions
  ['date', '2026-09-26'],
  ['timestamp', '2026-09-26T00:00:00Z'],
  ['Senate vote date', 'September 23, 2026,  02:16 PM'],
  ['Senate menu date', '24-Sep'],
  ['HTTP date', 'Sun, 27 Sep 2026 11:20:23 GMT'],
  ['US date', '09/27/2026'],
  ['time', '02:16 PM'],
  ['Congress', '119th Congress'],
  ['session name', '2026 Regular Session'],
  ['session identifier', '2022ss1'],
  ['session long name', 'Second Regular Session 124th General Assembly (2026)'],
  // URLs of the APIs we call
  [
    'Congress.gov URL',
    'GET https://api.congress.gov/v3/bill/119/hr/1234/actions?format=json&offset=250&limit=250',
  ],
  [
    'Congress.gov URL with a + in the query',
    'GET https://api.congress.gov/v3/bill/119?fromDateTime=2026-09-01T00:00:00Z&sort=updateDate+desc&format=json',
  ],
  ['Congress.gov URL', 'GET https://api.congress.gov/v3/member/congress/119/IN?format=json'],
  [
    'senate.gov vote file',
    'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00241.xml',
  ],
  ['senate.gov menu file', 'vote_menu_119_2.xml'],
  ['GovInfo URL', 'https://api.govinfo.gov/packages/BILLS-119hr1ih/htm'],
  [
    'Open States URL with encoded ids',
    'GET https://v3.openstates.org/bills?jurisdiction=ocd-jurisdiction%2Fcountry%3Aus%2Fstate%3Ain%2Fgovernment&session=2026&per_page=20&page=3',
  ],
  [
    'Census URL without its query',
    'GET https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress',
  ],
  ['Census parameters', 'benchmark=Public_AR_Current&vintage=Current_Current&layers=54,56,58'],
  // UUIDs and hashes
  ['Open States id', 'ocd-bill/3f2504e0-4f89-11d3-9a0c-0305e82c3301'],
  ['UUID starting with digits', '12345678-1234-4234-8234-123456789012'],
  ['SHA-256', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'],
  // Legislators
  ['legislator name', 'Todd Young'],
  ['legislator with party and district', 'Rep. Carson, André [D-IN-7]'],
  ['roll-call voter name', 'Walker G'],
  ['roll-call voter name', 'Ford J.D.'],
  ['LIS member id', 'S391'],
  ['bioguide id', 'C001072'],
  // Operational log text
  ['rate limit', '5000 requests per hour'],
  ['retry summary', 'failed after 4 attempts (max-attempts); last: HTTP 503, Retry-After 30000 ms'],
  ['ingest progress', 'upserted 20 bills this run'],
  ['ingest timing', 'finished 20 bills this run in 12345 ms'],
  ['retry timing', 'gave up after 4 attempts, in 30000 ms'],
  ['change summary', '3 changes took place'],
  ['committee name', 'Committee on Ways and Means'],
  ['committee referral', 'Referred to Committee on Roads and Transportation'],
  ['building with no street type', '303 Hart Senate Office Building'],
  ['city, state and ZIP with no street', 'Indianapolis, IN 46204'],
  ['pagination', 'page 3 of 12'],
  ['rate-limit header', 'x-ratelimit-remaining: 4999'],
  // Prefix evidence stands when no strong street follows the number
  ['bill vote result', 'Senate Bill 5 passed 41-9'],
  ['bill by chamber and number', 'Senate Bill 5'],
  ['roll call', 'Roll Call 244'],
  ['public law', 'Public Law 118-5'],
  ['numbered item', 'No. 5'],
  ['first name Bill', 'Bill Smith voted yes'],
  ['the senior senator', 'the Sr. Senator'],
  ['Senate Resolution before a committee report', 'SR 37 Do Pass'],
  [
    'Senate Resolution before a lower-case spelled-out type',
    'SR 37 honors the state highway crews',
  ],
  ['amendment to a bill', 'Amendment No. 3 to HB 1001'],
  ['bill before a title with an abbreviation in it', 'SB 1 Dr. Smith testified'],
  ['bill before words and then a route', 'SB 5 concerning highway 31'],
  // Encoded identifiers and operational text
  ['escaped ampersand between bill identifiers', 'HB 1001 &amp; SB 5'],
  ['escaped committee name', 'Committee on Ways &amp; Means'],
  ['percent sign as a reference', '50&#37; of 3 bills'],
  ['legacy-escaped bill identifier', 'HB%u00201001'],
  ['JSON-escaped stack trace', 'Error: boom\\n    at run (file.ts:1:1)'],
  ['JSON-escaped roll call', 'Roll Call 123:\\n yeas 57, nays 41'],
  ['JSON-escaped committee report', 'HB 1001\\nDo Pass'],
  ['Windows path', 'C:\\new\\temp\\1 file'],
  [
    'JSON log line of identifiers',
    '{"level":30,"scope":"federal:bills:119","msg":"ingest finished"}',
  ],
];

describe('scrubStreetAddresses', () => {
  it.each(FULLY_REDACTED)('replaces the whole of %j', (text) => {
    expect(scrubStreetAddresses(text)).toBe(REDACTED_ADDRESS_PLACEHOLDER);
  });

  it.each(KEPT_BYTE_IDENTICAL)('keeps %j byte-identical', (text) => {
    expect(scrubStreetAddresses(text)).toBe(text);
  });

  it('replaces only the address part of a longer string', () => {
    expect(scrubStreetAddresses('resolving 2405 N Wells St, Fort Wayne')).toBe(
      `resolving ${REDACTED_ADDRESS_PLACEHOLDER}`,
    );
    expect(scrubStreetAddresses('Error: boom at 101 W Ohio St\n    at run (file.ts:1:1)')).toBe(
      `Error: boom at ${REDACTED_ADDRESS_PLACEHOLDER}\n    at run (file.ts:1:1)`,
    );
  });

  it('replaces every address in a string and is stable across calls (no lastIndex state)', () => {
    const text = 'from 1 Main St to 2 Oak Ave';
    const expected = `from ${REDACTED_ADDRESS_PLACEHOLDER} to ${REDACTED_ADDRESS_PLACEHOLDER}`;
    expect(scrubStreetAddresses(text)).toBe(expected);
    expect(scrubStreetAddresses(text)).toBe(expected);
  });
});

describe('scrubStreetAddresses — address vector table', () => {
  it.each(ADDRESS_VECTORS)('replaces the whole address (%s): %j', (_form, text) => {
    expect(scrubStreetAddresses(text)).toBe(REDACTED_ADDRESS_PLACEHOLDER);
  });

  it.each(ADDRESS_VECTORS)('replaces it on the logger hook path too (%s): %j', (_form, text) => {
    const line = `${JSON.stringify({ level: 30, msg: text })}\n`;
    expect(JSON.parse(redactSerializedLogLine(line))).toEqual({
      level: 30,
      msg: REDACTED_ADDRESS_PLACEHOLDER,
    });
  });

  it.each(ADDRESS_IN_CONTEXT_VECTORS)(
    'replaces only the address (%s): %j',
    (_form, text, expected) => {
      expect(scrubStreetAddresses(text)).toBe(expected);
    },
  );

  it.each(NON_ADDRESS_VECTORS)('keeps a %s byte-identical: %j', (_kind, text) => {
    expect(scrubStreetAddresses(text)).toBe(text);
  });
});

describe('scrubStreetAddresses — percent-encoded addresses', () => {
  it('redacts a %20-encoded address in a logged URL and keeps the rest of the URL byte for byte', () => {
    expect(
      scrubStreetAddresses(
        'GET https://api.congress.gov/v3/search?q=200%20W%20Washington%20St%2C%20Indianapolis%2C%20IN%2046204&format=json',
      ),
    ).toBe(`GET https://api.congress.gov/v3/search?q=${REDACTED_ADDRESS_PLACEHOLDER}&format=json`);
  });

  it('redacts a form-encoded (+) address and keeps the encoded parameters after it', () => {
    expect(
      scrubStreetAddresses(
        'onelineaddress?address=200+W+Washington+St%2C+Indianapolis%2C+IN+46204&benchmark=Public_AR_Current&layers=54%2C56%2C58',
      ),
    ).toBe(
      `onelineaddress?address=${REDACTED_ADDRESS_PLACEHOLDER}&benchmark=Public_AR_Current&layers=54%2C56%2C58`,
    );
  });

  it('redacts a double-encoded address (a URL carried inside a URL)', () => {
    expect(
      scrubStreetAddresses('next=%2Fgeocode%3Faddress%3D200%2520W%2520Washington%2520St&page=2'),
    ).toBe(`next=%2Fgeocode%3Faddress%3D${REDACTED_ADDRESS_PLACEHOLDER}&page=2`);
  });

  it('redacts a structured address split across street, city, state and zip query fields', () => {
    expect(
      scrubStreetAddresses(
        'address?street=200+W+Washington+St&city=Indianapolis&state=IN&zip=46204&format=json',
      ),
    ).toBe(`address?street=${REDACTED_ADDRESS_PLACEHOLDER}&format=json`);
  });

  it('redacts an address that is only partly encoded', () => {
    expect(scrubStreetAddresses('200 W%20Washington St%2C Indianapolis')).toBe(
      REDACTED_ADDRESS_PLACEHOLDER,
    );
  });

  it('does not throw on malformed escapes and still redacts the address beside them', () => {
    expect(scrubStreetAddresses('%zz %E0%A4%A 200%20W%20Washington%20St %')).toBe(
      `%zz %E0%A4%A ${REDACTED_ADDRESS_PLACEHOLDER} %`,
    );
  });

  it.each([
    'GET https://v3.openstates.org/bills?jurisdiction=ocd-jurisdiction%2Fcountry%3Aus%2Fstate%3Ain%2Fgovernment&session=2026&per_page=20',
    'GET https://api.congress.gov/v3/bill/119?fromDateTime=2026-09-01T00:00:00Z&sort=updateDate+desc&format=json',
    'If-Modified-Since: 2026-09-26T00:00:00+00:00',
    '50%25 of 3 bills',
    'layers=54%2C56%2C58',
  ])('keeps encoded text that is not an address byte-identical: %j', (text) => {
    expect(scrubStreetAddresses(text)).toBe(text);
  });

  it('redacts an encoded address in a serialized log line (the logger hook path)', () => {
    const line = `${JSON.stringify({ level: 20, endpoint: 'GET https://example.test/?q=1%20Main%20St' })}\n`;
    expect(redactSerializedLogLine(line)).toBe(
      `${JSON.stringify({ level: 20, endpoint: `GET https://example.test/?q=${REDACTED_ADDRESS_PLACEHOLDER}` })}\n`,
    );
  });
});

describe('STREET_ADDRESS_PATTERN', () => {
  it('has no capturing groups (the scrubber reads each match offset from a replace callback)', () => {
    const groupCountProbe = new RegExp(`${STREET_ADDRESS_PATTERN.source}|`);
    expect(groupCountProbe.exec('')).toHaveLength(1);
  });

  it('is global', () => {
    expect(STREET_ADDRESS_PATTERN.flags).toContain('g');
  });
});

describe('scrubStreetAddresses — robustness', () => {
  const ADVERSARIAL_SHAPE_LENGTH = 8 * 1_024;

  it('is idempotent (the logger may scrub a string that was already scrubbed)', () => {
    const texts = [
      '200 W Washington St, Indianapolis, IN 46204',
      'from 1 Main St to 2 Oak Ave',
      'q=200%20W%20Washington%20St%2C%20Indianapolis',
      '500 Main St NW Apt 2',
    ];
    for (const text of texts) {
      const once = scrubStreetAddresses(text);
      expect(scrubStreetAddresses(once)).toBe(once);
    }
  });

  it('scans 64 KiB of adversarial input in linear time', () => {
    const shapes = [
      '1 ',
      '1 a ',
      '1 N N ',
      '12 Oak Elm Pine Ash ',
      '%20',
      '+',
      '%C3',
      '1 Main St Apt 1 ',
      // M1-11: near misses of the spelled-number, typeless-lowercase and five-word-city rules.
      'one ',
      'One Hundred ',
      'twenty-one Main ',
      '1 a, b, in 4620 ',
      '1 Main St, A B C D E F ',
      '1 Main St\\nA B C D E ',
    ];
    const adversarial = shapes
      .map((shape) => shape.repeat(Math.ceil(ADVERSARIAL_SHAPE_LENGTH / shape.length)))
      .join('');
    scrubInLinearWork(adversarial);
  });

  it('scans adversarial encodings and prefix-dense text in linear time', () => {
    const shapes = [
      '\\',
      '\\n',
      '1\\n',
      '&a',
      '&#1',
      '%u',
      '%C3',
      'HB 1 ',
      'Sr 1 ',
      'Bill 5 Main ',
      // M1-11: near misses of the military rule.
      'PSC 1 ',
      'Unit 1 Box 1 ',
      'APO AE ',
      'USS A B ',
    ];
    const adversarial = shapes
      .map((shape) => shape.repeat(Math.ceil(ADVERSARIAL_SHAPE_LENGTH / shape.length)))
      .join('');
    scrubInLinearWork(adversarial);
  });
});

describe('scrubStreetAddresses — whitespace runs after an address (M1-11 final pass)', () => {
  const RUN_LENGTH = 16_000;

  it.each([
    ['spaces', ' '],
    ['line breaks', '\n'],
    ['mixed whitespace', ' \n\t'],
  ])('scans an address followed by 16,000 %s in linear work', (_kind, whitespace) => {
    // A break of two adjacent optional whitespace runs ("\s*,?\s*" before a ZIP) split a long run
    // every possible way: 1.4 s at 16,000 spaces before the fix pass, 1.5 ms after.
    const text = `1 Main St${whitespace.repeat(Math.ceil(RUN_LENGTH / whitespace.length))}x`;
    expect(scrubInLinearWork(text)).toBe(`${REDACTED_ADDRESS_PLACEHOLDER}${text.slice(9)}`);
  });
});

describe('scrubStreetAddresses — quarter-mebibyte encoded lines', () => {
  const QUARTER_MEBIBYTE = 256 * 1_024;
  const noise =
    'Processed HB 1001 - roll call 119-2-00244 recorded 57-41; district IN-CD-07; GEOID 18097; ' +
    'ingest federal:bills:119 at 2026-09-26T00:00:00Z. ';
  const address = '200 W Washington St, Indianapolis, IN 46204. ';
  const line = `${noise.repeat(9)}${address}`.repeat(
    Math.ceil(QUARTER_MEBIBYTE / (noise.length * 9 + address.length)),
  );

  it.each([
    ['percent-encoded', encodeURIComponent(line)],
    ['form-encoded', line.replaceAll(' ', '+')],
    ['&nbsp;-spaced', line.replaceAll(' ', '&nbsp;')],
    ['%u0020-spaced', line.replaceAll(' ', '%u0020')],
    ['twice-serialised', JSON.stringify(line.replaceAll('. ', '.\n'))],
  ])('redacts every address in a %s quarter-mebibyte line in linear work', (_encoding, encoded) => {
    const text = encoded.slice(0, QUARTER_MEBIBYTE);
    const result = scrubInLinearWork(text);
    expect(result).not.toContain('Washington');
    expect(result).toContain(REDACTED_ADDRESS_PLACEHOLDER);
  });
});

describe('work meter (exact counts)', () => {
  it('counts one pattern pass over the original and one over each normalised view', () => {
    const text = 'GET /?q=200%2520W%2520Washington%2520St&page=2';
    const views = normalisedViews(text);
    expect(views).toHaveLength(2);
    const work = measureWork((meter) => scrubStreetAddresses(text, meter));
    expect(work['pattern-pass']).toBe(1 + views.length);
    expect(work['pattern-pass-code-unit']).toBe(
      text.length + views.reduce((total, view) => total + view.text.length, 0),
    );
    expect(work['normalisation-round']).toBe(views.length);
  });

  it('counts one pattern pass and no normalisation for plain text', () => {
    const text = 'roll call 119-2-00244 recorded 57-41';
    const work = measureWork((meter) => scrubStreetAddresses(text, meter));
    expect(work['pattern-pass']).toBe(1);
    expect(work['pattern-pass-code-unit']).toBe(text.length);
    expect(work['normalisation-round']).toBe(0);
  });

  it('counts every value of a record once, keys scrubbed and location keys skipped', () => {
    const record = { a: 'x', b: { c: 1 }, d: [1, 2], address: 'dropped' };
    const work = measureWork((meter) => redactLogRecord(record, meter));
    // The record, 'x', { c: 1 }, 1, [1, 2], 1 and 2; `address` is dropped unvisited.
    expect(work['record-value']).toBe(7);
    // Strings scanned: the keys a, b, c, d and the value 'x', one pass each.
    expect(work['pattern-pass']).toBe(5);
    expect(work['duplicate-key-probe']).toBe(0);
  });
});

describe('isLocationKey', () => {
  it.each([
    'address',
    'Address',
    'matchedAddress',
    'addressComponents',
    'addressInformation',
    'streetName',
    'STREET',
    'lat',
    'lng',
    'lon',
    'latitude',
    'longitude',
    'coordinates',
    'coords',
    'geometry',
    'zip',
    'ZIP',
    'zipcode',
    'postal_code',
    'postalcode',
  ])('drops %j', (key) => {
    expect(isLocationKey(key)).toBe(true);
  });

  it.each([
    'zip_code',
    'ZIP_CODE',
    'zip-code',
    'zipCode',
    'postcode',
    'post_code',
    'postal_code',
    'postalCode',
    'latLng',
    'latlng',
    'lat_lng',
    'latLon',
    'lat_long',
    'coordinates',
    'geometry',
  ])('drops the location spelling %j', (key) => {
    expect(isLocationKey(key)).toBe(true);
  });

  it.each([
    'matchedCoordinates',
    'inputGeometry',
    'homeZipCode',
    'resident_postal_code',
    'shippingPostcode',
    'userLatLng',
    'matchedLatitude',
    'centroidLongitude',
  ])('drops the compound location key %j', (key) => {
    expect(isLocationKey(key)).toBe(true);
  });

  it.each([
    'endpoint',
    'status',
    'district',
    'msg',
    'latency',
    'zipper',
    'level',
    'err',
    'location',
    'geographies',
    'coordinator',
    'translate',
    'zipFile',
    'postCount',
    'longRunning',
  ])('keeps %j', (key) => {
    expect(isLocationKey(key)).toBe(false);
  });

  it.each([
    'zip5',
    'zip4',
    'zip_5',
    'zipPlus4',
    'zip_plus_4',
    'ZIP5',
    'residentZip',
    'userZip',
    'homeZIP',
    'user_zip',
    'postal',
    'userPostal',
    'userLat',
    'homeLng',
    'user_lat',
    'home-lng',
    'centroidLon',
    'matchedCoords',
    'matchedCoordinate',
    'addr',
    'ipAddr',
  ])('drops the compound or short location key %j (M1-11)', (key) => {
    expect(isLocationKey(key)).toBe(true);
  });

  it.each([
    'plat',
    'unzip',
    'gzip',
    'salon',
    'isLong',
    'tooLong',
    'related',
    'legislatorCount',
    'violation',
  ])('keeps %j, a location word only as a lowercase run inside another word (M1-11)', (key) => {
    expect(isLocationKey(key)).toBe(false);
  });

  it('drops compound location keys end to end through the log hook', () => {
    expect(
      JSON.parse(
        redactSerializedLogLine('{"zip5":"46204","userLat":39.7,"homeLng":-86.1,"postal":"46204"}'),
      ),
    ).toEqual({});
  });
});

describe('redactLogRecord', () => {
  it('drops location keys at depth 0, at depth 3, and inside arrays', () => {
    const record = {
      address: '200 W Washington St',
      level: 30,
      one: { two: { three: { matchedAddress: 'x', kept: 'yes', zip: '46204' } } },
      matches: [{ addressComponents: { streetName: 'Washington' }, lat: 39.76, lng: -86.16 }],
      coordinates: { x: 1, y: 2 },
    };
    expect(redactLogRecord(record)).toEqual({
      level: 30,
      one: { two: { three: { kept: 'yes' } } },
      matches: [{}],
    });
  });

  it('scrubs a street address out of a key, keeping the entry under the placeholder', () => {
    expect(
      redactLogRecord({ cache: { '200 W Washington St, Indianapolis, IN 46204': 1 } }),
    ).toEqual({ cache: { [REDACTED_ADDRESS_PLACEHOLDER]: 1 } });
  });

  it('scrubs keys at any depth and inside arrays, only the address part, values too', () => {
    expect(
      redactLogRecord({
        runs: [{ 'lookup 101 w ohio st': { note: 'at 1 Main St', kept: 'S391' } }],
        '200%20W%20Washington%20St': true,
      }),
    ).toEqual({
      runs: [
        {
          [`lookup ${REDACTED_ADDRESS_PLACEHOLDER}`]: {
            note: `at ${REDACTED_ADDRESS_PLACEHOLDER}`,
            kept: 'S391',
          },
        },
      ],
      [REDACTED_ADDRESS_PLACEHOLDER]: true,
    });
  });

  it('keeps every entry when several keys scrub to the same text, numbering the later ones', () => {
    expect(
      redactLogRecord({
        '200 W Washington St': 1,
        '101 W Ohio St': 2,
        '1 Main St': 3,
        'lookup 1 Main St': 4,
        'lookup 2 Main St': 5,
      }),
    ).toEqual({
      [REDACTED_ADDRESS_PLACEHOLDER]: 1,
      [`${REDACTED_ADDRESS_PLACEHOLDER} (2)`]: 2,
      [`${REDACTED_ADDRESS_PLACEHOLDER} (3)`]: 3,
      [`lookup ${REDACTED_ADDRESS_PLACEHOLDER}`]: 4,
      [`lookup ${REDACTED_ADDRESS_PLACEHOLDER} (2)`]: 5,
    });
  });

  it('numbers past a key that already reads like a numbered one, wherever it appears', () => {
    // `N Main St (k)` scrubs to the literal spelling `[redacted-address] (k)`.
    expect(
      redactLogRecord({
        '1 Main St': 1,
        '2 Main St (2)': 2,
        '3 Main St': 3,
        '4 Main St (4)': 4,
        '5 Main St': 5,
        '6 Main St': 6,
      }),
    ).toEqual({
      [PLACEHOLDER]: 1,
      [`${PLACEHOLDER} (2)`]: 2,
      [`${PLACEHOLDER} (3)`]: 3,
      [`${PLACEHOLDER} (4)`]: 4,
      [`${PLACEHOLDER} (5)`]: 5,
      [`${PLACEHOLDER} (6)`]: 6,
    });
    // After numbering has taken `(2)`, a literal `(2)` is itself a duplicate, numbered on its own.
    expect(
      redactLogRecord({
        '1 Main St': 1,
        '2 Main St': 2,
        '3 Main St (2)': 3,
        '4 Main St (2)': 4,
      }),
    ).toEqual({
      [PLACEHOLDER]: 1,
      [`${PLACEHOLDER} (2)`]: 2,
      [`${PLACEHOLDER} (2) (2)`]: 3,
      [`${PLACEHOLDER} (2) (3)`]: 4,
    });
  });

  it('keeps an own __proto__ key as an ordinary entry beside numbered ones', () => {
    const redacted = redactLogRecord(JSON.parse('{"__proto__":0,"1 Main St":1,"2 Main St":2}'));
    expect(JSON.stringify(redacted)).toBe(
      `{"__proto__":0,"${PLACEHOLDER}":1,"${PLACEHOLDER} (2)":2}`,
    );
    expect(Object.getPrototypeOf(redacted)).toBe(Object.prototype);
  });

  it('drops a key that already reads like the placeholder, so it never meets a numbered one', () => {
    // It contains `address`, so the key rule removes it before any key is scrubbed.
    expect(
      redactLogRecord({ [REDACTED_ADDRESS_PLACEHOLDER]: 'x', '1 Main St': 'y', kept: 'z' }),
    ).toEqual({ [REDACTED_ADDRESS_PLACEHOLDER]: 'y', kept: 'z' });
  });

  it('leaves keys without an address byte-identical', () => {
    const record = Object.fromEntries(KEPT_BYTE_IDENTICAL.map((text, index) => [text, index]));
    expect(redactLogRecord(record)).toEqual(record);
  });

  it('scrubs strings at any depth, including inside arrays', () => {
    expect(
      redactLogRecord({ msg: 'at 200 W Washington St', list: ['101 w ohio st', 'S391'] }),
    ).toEqual({
      msg: `at ${REDACTED_ADDRESS_PLACEHOLDER}`,
      list: [REDACTED_ADDRESS_PLACEHOLDER, 'S391'],
    });
  });

  it('replaces subtrees deeper than the cap instead of passing them through unscanned', () => {
    const buildNested = (depth: number): unknown =>
      depth === 0 ? { address: '1 Main St' } : { next: buildNested(depth - 1) };
    const serialized = JSON.stringify(redactLogRecord(buildNested(MAX_REDACTION_DEPTH + 4)));
    expect(serialized).toContain(REDACTED_DEPTH_PLACEHOLDER);
    expect(serialized).not.toContain('Main St');
    expect(serialized).not.toContain('address');
  });

  it('is pure: the input is not modified', () => {
    const record = { address: 'x', nested: { street: 'y' } };
    redactLogRecord(record);
    expect(record).toEqual({ address: 'x', nested: { street: 'y' } });
  });

  it('passes primitives through', () => {
    expect(redactLogRecord(42)).toBe(42);
    expect(redactLogRecord(null)).toBe(null);
    expect(redactLogRecord(true)).toBe(true);
  });
});

describe('redactSerializedLogLine', () => {
  it('parses, redacts and re-serialises a JSON line with a trailing newline', () => {
    const line = `${JSON.stringify({ level: 30, address: 'x', msg: 'at 1 Main St' })}\n`;
    expect(redactSerializedLogLine(line)).toBe(
      `${JSON.stringify({ level: 30, msg: `at ${REDACTED_ADDRESS_PLACEHOLDER}` })}\n`,
    );
  });

  it('falls back to scrubbing an unparseable line', () => {
    expect(redactSerializedLogLine('not json: 200 W Washington St, Indianapolis, IN 46204\n')).toBe(
      `not json: ${REDACTED_ADDRESS_PLACEHOLDER}\n`,
    );
  });

  it('keeps a line of identifiers byte for byte', () => {
    const line = `${JSON.stringify({
      level: 30,
      scope: 'federal:bills:119',
      bills: 'HB 1001 &amp; SB 5',
      msg: 'Senate Bill 5 passed 41-9',
    })}\n`;
    expect(redactSerializedLogLine(line)).toBe(line);
  });

  it('redacts an address split by an escaped line break in a string logged as JSON text', () => {
    const innerJson = JSON.stringify({ note: '715 S Calhoun\nSt, Fort Wayne, IN 46802' });
    const line = `${JSON.stringify({ level: 30, msg: innerJson })}\n`;
    expect(JSON.parse(redactSerializedLogLine(line))).toEqual({
      level: 30,
      msg: `{"note":"${REDACTED_ADDRESS_PLACEHOLDER}"}`,
    });
  });
});
