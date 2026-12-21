import {
  ESCAPED_WHITESPACE_STAND_IN,
  normalisedViews,
  type SourceSpan,
  sourceSpanOf,
} from './text-normalisation.js';
import { NO_WORK_METER, type WorkMeter } from './work-meter.js';

/** What a street address inside a logged string is replaced with. */
export const REDACTED_ADDRESS_PLACEHOLDER = '[redacted-address]' as const;

/** What a subtree deeper than {@link MAX_REDACTION_DEPTH} is replaced with (never passed through unscanned). */
export const REDACTED_DEPTH_PLACEHOLDER = '[redacted-depth-limit]' as const;

/** Nesting depth past which log records are truncated instead of scanned. */
export const MAX_REDACTION_DEPTH = 16;

/** The first suffix a key gets when scrubbing makes it collide with an earlier one: `key (2)`. */
const FIRST_DUPLICATE_KEY_NUMBER = 2;

/** Wraps alternatives in a non-capturing group. */
function oneOf(alternatives: readonly string[]): string {
  return `(?:${alternatives.join('|')})`;
}

/** An escape (`\s`), a character class (`[A-Z]`), or a single ASCII letter of a pattern fragment. */
const ESCAPE_CLASS_OR_LETTER_PATTERN = /\\.|\[(?:\\.|[^\]\\])*\]|[A-Za-z]/g;

/**
 * Makes the letters of a pattern fragment match in either case ("St" → "[Ss][Tt]"). Escapes and
 * character classes pass through unchanged, so a class spells out both cases itself. The address
 * pattern is compiled case-sensitively so that its capitalisation rules can be plain `[A-Z]`: V8's
 * inline modifiers (`(?-i:…)`, ES2025) mis-scoped case sensitivity inside this pattern.
 */
function anyCase(fragment: string): string {
  return fragment.replace(ESCAPE_CLASS_OR_LETTER_PATTERN, (token) =>
    token.length === 1 ? `[${token.toUpperCase()}${token.toLowerCase()}]` : token,
  );
}

/** Location words that may appear anywhere in a key, in any case. */
const LOCATION_KEY_WORDS_ANYWHERE = anyCase(
  oneOf([
    'addr', // address, ipAddr, homeAddr (IP addresses are never stored either)
    'street',
    'coordinate', // coordinates, matchedCoordinate; not "coordinator"
    'geometry',
    'latitude',
    'longitude',
    'lat[_-]?(?:lng|lon)',
    'zip[_-]?code',
    String.raw`zip[_-]?(?:plus|\d)`, // zip5, zip4, zip_5, zipPlus4, zip_plus_4
    'postal', // postal, postalCode, userPostal
    'post[_-]?code',
  ]),
);

/** Short location words that are a location key only as the whole key, in any case. */
const LOCATION_KEY_WHOLE_WORDS = `^${anyCase(oneOf(['lat', 'lng', 'lon', 'coords', 'zip']))}$`;

/**
 * The last word of a compound key: camelCase after a lowercase letter or digit (`userLat`,
 * `homeLng`, `residentZip`, `homeZIP`), or after `_`/`-` in any case (`user_lat`, `home-zip`).
 * Never a lowercase run inside a word: `plat`, `unzip`, `gzip`, `salon` stay. `Long` is left out on
 * purpose (`isLong`, `tooLong`).
 */
const LOCATION_KEY_FINAL_WORD = `${oneOf([
  `(?<=[a-z0-9])${oneOf(['Lat', 'LAT', 'Lng', 'LNG', 'Lon', 'LON', 'Zip', 'ZIP', 'Coords'])}`,
  `[_-]${anyCase(oneOf(['lat', 'lng', 'lon', 'zip', 'coords']))}`,
])}$`;

/**
 * Keys removed wholesale. Anywhere in the key, any case: `addr` (so `address`, `ipAddr`), `street`,
 * and the unambiguous location words `coordinate`, `geometry`, `latitude`, `longitude`, `latLng` /
 * `latLon`, `zipCode`, `zip5` / `zip4` / `zipPlus4`, `postal` and `postcode` (each also with `_`
 * or `-` between its parts), so compound keys such as `matchedCoordinates` or `homeZipCode` go too.
 * Only as the whole key, any case: `lat`, `lng`, `lon`, `coords` and `zip`, which inside other words
 * would take `latency` or `zipper`. As the last word of a camelCase or `_`/`-` compound:
 * `userLat`, `homeLng`, `residentZip`, `user_zip`, `matchedCoords`.
 *
 * Compiled case-sensitively, with the case-insensitive parts spelled through `anyCase`, so that a
 * camelCase boundary can be told from a lowercase run (`userLat` goes, `plat` stays). Not global,
 * so `test()` is stateless.
 */
export const LOCATION_KEY_PATTERN: RegExp = new RegExp(
  oneOf([LOCATION_KEY_WORDS_ANYWHERE, LOCATION_KEY_WHOLE_WORDS, LOCATION_KEY_FINAL_WORD]),
);

/** Each word as written (Title case) and in capitals, the two ways a capitalised address appears. */
function titleAndUpperCase(words: readonly string[]): readonly string[] {
  return [...words, ...words.map((word) => word.toUpperCase())];
}

const HEXADECIMAL_RADIX = 16;
const CODE_UNIT_ESCAPE_DIGITS = 4;

/** One UTF-16 code unit as a pattern escape (`\u001f`), usable inside a character class. */
function codeUnitEscape(character: string): string {
  const hexadecimal = character.charCodeAt(0).toString(HEXADECIMAL_RADIX);
  return `\\u${hexadecimal.padStart(CODE_UNIT_ESCAPE_DIGITS, '0')}`;
}

/** Abbreviated street types: rarely anything else, so they count in any letter case ("101 w ohio st"). */
const ABBREVIATED_STREET_SUFFIXES = [
  'St',
  'Ave',
  'Blvd',
  'Rd',
  'Dr',
  'Ln',
  'Ct',
  'Pl',
  'Pkwy',
  'Hwy',
  'Trl',
  'Cir',
  'Ter',
  'Sq',
] as const;

/**
 * Spelled-out street types that are rarely ordinary words right after a number, so they count in
 * any letter case ("1600 pennsylvania avenue"). Against a legislative number prefix they count only
 * capitalised, since a bill title reads "SB 5 State highway matters" (see {@link STRONG_STREET}).
 */
const SPELLED_OUT_STREET_SUFFIXES = [
  'Street',
  'Avenue',
  'Boulevard',
  'Parkway',
  'Highway',
  'Terrace',
] as const;

/** Street types that count in any letter case. */
const DISTINCTIVE_STREET_SUFFIXES = [
  ...ABBREVIATED_STREET_SUFFIXES,
  ...SPELLED_OUT_STREET_SUFFIXES,
] as const;

/**
 * Street types that are also everyday words ("57 votes needed to pass", "20 bills this run", "3
 * changes took place"). They make an address only when the street is capitalised ("1234 Deer Run",
 * "321 OAK TRAIL"), or when a state and a ZIP follow.
 */
const EVERYDAY_WORD_STREET_SUFFIXES = [
  'Road',
  'Drive',
  'Lane',
  'Court',
  'Circle',
  'Place',
  'Way',
  'Pike',
  'Trail',
  'Loop',
  'Run',
  'Pass',
  'Square',
] as const;

/** Words that introduce the secondary unit of an address ("Apt 2", "Suite 300", "Lot 14"). */
const UNIT_DESIGNATORS = [
  'Apt',
  'Apartment',
  'Suite',
  'Ste',
  'Unit',
  'Bldg',
  'Building',
  'Floor',
  'Fl',
  'Rm',
  'Room',
  'Lot',
  'Trlr',
  'Trailer',
] as const;

/** USPS codes for the states, DC, and the inhabited territories. */
// biome-ignore format: fifty-six two-letter codes read better as a grid than one per line.
const STATE_CODES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN',
  'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV',
  'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN',
  'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC', 'PR', 'VI', 'GU', 'AS', 'MP',
] as const;

/** States spelled out: Indiana and its neighbours. */
const SPELLED_STATE_NAMES = ['Indiana', 'Illinois', 'Ohio', 'Kentucky', 'Michigan'] as const;

/**
 * What comes right before a bill, resolution, roll-call or amendment number, in any case. A number
 * after one of these ("HB 1001 Do Pass", "SB 5 State highway matters", "Roll Call 123") is an
 * identifier, not a house number, unless a strong street follows it (see {@link HOUSE_NUMBER_START}).
 *
 * Accepted, not tuned (M1-11, measured 2026-12-21 on 3,928 bills of the 119th Congress and Indiana's
 * 2026 session): the display form `"<identifier> <title>"` loses "Main Street … Act" titles and
 * "Dr." honorifics ("HR 4 Commemorating Dr. Martin Luther King Jr. Day."), 12 strings or 0.31%,
 * because a strong street beats the prefix. No code logs that form (titles reach only CLI stdout
 * and page HTML), and tuning would reopen "Bill 200 W Washington St". `redaction.bill-titles.test.ts`
 * pins the counts.
 */
const LEGISLATIVE_NUMBER_PREFIXES = [
  'H(?:B|R|CR|JR|EA)', // Indiana: HB, HR, HCR, HJR, HEA
  'S(?:B|CR|JR|EA)', // Indiana: SB, SCR, SJR, SEA (SR is capitals-only, below)
  String.raw`H\.?\s?R`, // H.R. 1234, H R 1234
  String.raw`S\.`, // S. 5 (the period is required: "the user's 200 W Washington St" is an address)
  String.raw`(?:H|S)\.?\s?(?:J\.?\s?|Con\.?\s?)?Res`, // H.Res., S.J.Res., H.Con.Res., hjres
  'Bill',
  'Resolution',
  'Call',
  'Vote',
  'Amdt',
  'Amendment',
  String.raw`No\.`, // Amendment No. 5
  String.raw`P\.?\s?L`,
  'Law',
] as const;

/**
 * Prefixes that count only in capitals: Indiana's Senate Resolution is "SR 37", while "Sr" and "sr"
 * are the name suffix ("John Smith Sr 5 Main St").
 */
const CAPITALS_ONLY_LEGISLATIVE_NUMBER_PREFIXES = ['SR'] as const;

const LEGISLATIVE_NUMBER_PREFIX = oneOf([
  anyCase(oneOf(LEGISLATIVE_NUMBER_PREFIXES)),
  oneOf(CAPITALS_ONLY_LEGISLATIVE_NUMBER_PREFIXES),
]);

/**
 * One character of the gap between the parts of a street: any whitespace, line breaks included (an
 * address may span lines), or the stand-in for a JSON-escaped `\n`, `\r` or `\t` in a normalised
 * view ("200 W Washington\nSt" logged after double serialisation).
 */
const STREET_GAP_CHARACTER = `[\\s${codeUnitEscape(ESCAPED_WHITESPACE_STAND_IN)}]`;
/** The gap between the parts of one street (house number, direction, name, type, route number). */
const SPACE = `${STREET_GAP_CHARACTER}+`;
/**
 * Real whitespace only, line breaks included: what may separate a street from its unit or locality.
 * A JSON-escaped line break does not, because in serialised data it usually begins another field,
 * and a unit or a city, state and ZIP left on their own are not an address.
 */
const WHITESPACE = String.raw`\s+`;
/** Spaces and tabs only: the words of one city name never run on into the next line. */
const INLINE_SPACE = String.raw`[^\S\r\n]+`;
/** The end of a token ("N." and "IN-" end; "North" does not end after "N"). */
const TOKEN_END = '(?![A-Za-z0-9])';
/** `&city=`, `&state=`, `&zip=`: field breaks of a structured address in a decoded query string. */
const QUERY_FIELD_BREAK = anyCase('&(?:city|town|state|zip|zip_?code|postal_?code|postcode)=');
/** A comma (or a structured query field) between address parts. */
const COMMA_BREAK = oneOf([String.raw`\s*,\s*`, QUERY_FIELD_BREAK]);
/** A comma, a structured query field, or whitespace (line breaks included) between address parts. */
const PART_BREAK = oneOf([String.raw`\s*,\s*`, QUERY_FIELD_BREAK, WHITESPACE]);
/** Before a ZIP: optional whitespace and comma ("IN 46204", "IN, 46204"), or a query field. */
const ZIP_BREAK = oneOf([String.raw`\s*(?:,\s*)?`, QUERY_FIELD_BREAK]);

/** N, S, E, W, NE…SW (with or without periods), and the spelled-out forms, in any case. */
const DIRECTIONAL =
  oneOf([
    anyCase('(?:North|South)(?:[- ]?(?:East|West))?'),
    anyCase('East'),
    anyCase('West'),
    String.raw`[NSns]\.?\s?[EWew]\.?`,
    String.raw`[NSEWnsew]\.?`,
  ]) + TOKEN_END;

/** "200", "1234A", "123-125", "123 1/2". */
const HOUSE_NUMBER = String.raw`\d{1,6}(?:-\d{1,6})?[A-Za-z]?(?:${SPACE}\d/\d)?`;

/** Latin letters with diacritics (Latin-1 Supplement and Latin Extended-A/B), and their capitals. */
const ACCENTED_LETTERS = String.raw`\u00C0-\u024F`;
const ACCENTED_CAPITALS = String.raw`\u00C0-\u00DE`;

const STREET_NAME_WORD = `[A-Za-z0-9${ACCENTED_LETTERS}][A-Za-z0-9${ACCENTED_LETTERS}'’.-]*`;
const CAPITALISED_STREET_NAME_WORD = `[A-Z0-9${ACCENTED_CAPITALS}][A-Za-z0-9${ACCENTED_LETTERS}'’.-]*`;
/**
 * One to five words before the street type: "Washington", "Dr Martin Luther King Jr". Lazy, so a
 * name ends at its first street type and "1 Main St to 2 Oak Ave" is two addresses, not one.
 */
const STREET_NAME = `(?:${STREET_NAME_WORD}${SPACE}){1,5}?`;
const CAPITALISED_STREET_NAME = `(?:${CAPITALISED_STREET_NAME_WORD}${SPACE}){1,5}?`;
const DISTINCTIVE_SUFFIX = `${anyCase(oneOf(DISTINCTIVE_STREET_SUFFIXES))}\\b\\.?`;
/** An abbreviated type in any case ("St", "st", "ST"), or a spelled-out one capitalised ("Avenue", "AVENUE"). */
const STRONG_SUFFIX =
  oneOf([
    anyCase(oneOf(ABBREVIATED_STREET_SUFFIXES)),
    oneOf(titleAndUpperCase(SPELLED_OUT_STREET_SUFFIXES)),
  ]) + String.raw`\b\.?`;
const EVERYDAY_SUFFIX = `${anyCase(oneOf(EVERYDAY_WORD_STREET_SUFFIXES))}\\b\\.?`;
const CAPITALISED_EVERYDAY_SUFFIX = `${oneOf(titleAndUpperCase(EVERYDAY_WORD_STREET_SUFFIXES))}\\b\\.?`;

/** "Apt 2", "Suite A-100", "Unit B", "Apt. #3", "#300", "3rd Floor". */
const UNIT = oneOf([
  anyCase(oneOf(UNIT_DESIGNATORS)) +
    String.raw`\b\.?\s*#?\s*` +
    oneOf([String.raw`[A-Za-z]{0,2}-?\d[A-Za-z0-9-]*`, `[A-Za-z]${TOKEN_END}`]),
  String.raw`#\s*[A-Za-z0-9][A-Za-z0-9-]*`,
  anyCase(String.raw`\d{1,3}(?:st|nd|rd|th)\s+(?:Floor|Fl)\b\.?`),
]);
const UNITS = `(?:${PART_BREAK}${UNIT}){0,2}`;
const POST_DIRECTIONAL = `(?:${SPACE}${DIRECTIONAL})?`;

const CITY_WORD = `[A-Za-z${ACCENTED_LETTERS}][A-Za-z${ACCENTED_LETTERS}'’.-]*`;
const CAPITALISED_CITY_WORD = `[A-Z${ACCENTED_CAPITALS}][A-Za-z${ACCENTED_LETTERS}'’.-]*`;
/** One to three words on one line. */
const CITY = `${CITY_WORD}(?:${INLINE_SPACE}${CITY_WORD}){0,2}`;
const CAPITALISED_CITY = `${CAPITALISED_CITY_WORD}(?:${INLINE_SPACE}${CAPITALISED_CITY_WORD}){0,2}`;
/**
 * One to five words on one line ("Fort Wayne North Ridge Heights"): only where a capitalised state
 * and a ZIP confirm the run is a city, since an unconfirmed run that long would swallow the
 * capitalised prose after an address.
 */
const CITY_UP_TO_FIVE_WORDS = `${CITY_WORD}(?:${INLINE_SPACE}${CITY_WORD}){0,4}`;
const STATE = anyCase(oneOf([...STATE_CODES, ...SPELLED_STATE_NAMES])) + TOKEN_END;
const CAPITALISED_STATE =
  oneOf([...STATE_CODES, ...titleAndUpperCase(SPELLED_STATE_NAMES)]) + TOKEN_END;
const ZIP_CODE = String.raw`\d{5}(?:-\d{4})?` + TOKEN_END;

/** Ahead: a capitalised state, or a state and/or a ZIP (evidence that the words before are a city). */
const STATE_OR_ZIP_AHEAD = `(?=${PART_BREAK}${CAPITALISED_STATE}|(?:${PART_BREAK}${STATE})?${ZIP_BREAK}${ZIP_CODE})`;
/**
 * Ahead, past any post-direction and units: an optional city, a capitalised state, and a ZIP
 * (", Indianapolis, IN 46204", " Zionsville IN 46077"). Strong enough to make an address of a
 * street with no street type ("200 W Washington, Indianapolis, IN 46204", "1234 SR 37, …").
 */
const CAPITALISED_STATE_AND_ZIP_AHEAD =
  `(?=${POST_DIRECTIONAL}${UNITS}(?:${PART_BREAK}${CITY_UP_TO_FIVE_WORDS})?` +
  `${PART_BREAK}${CAPITALISED_STATE}${ZIP_BREAK}${ZIP_CODE})`;
/**
 * Units a timing or progress line puts right after a number ("in 20500 ms", "in 12345 rows"). A
 * five-digit number followed by one is a measurement, not a ZIP, for the lowercase rule below
 * (M1-11 fix pass): "fetched 7 pages, ok, in 20500 ms" is the HTTP client's and ingest's own
 * output, and a lowercase "in" reads as Indiana there.
 */
const MEASUREMENT_UNITS = [
  'ms',
  'milliseconds',
  's',
  'sec',
  'seconds',
  'min',
  'minutes',
  'rows',
  'bytes',
  'KiB',
  'MiB',
  'GiB',
  'KB',
  'MB',
  'GB',
  '%',
] as const;
/** Optional spaces and tabs, then a measurement unit as a whole token, in any case. */
const TRAILING_MEASUREMENT_UNIT =
  String.raw`[^\S\r\n]*` + anyCase(oneOf(MEASUREMENT_UNITS)) + TOKEN_END;

/**
 * Ahead: a lowercase state set off by commas after a city (", carmel, in 46032"), whose ZIP is not
 * a measurement ("…, in 20500 ms"). "4 attempts, in 30000 ms" has no city between its comma and
 * its "in" in any case.
 */
const LOWERCASE_STATE_AND_ZIP_AHEAD =
  `(?=${POST_DIRECTIONAL}${UNITS}${COMMA_BREAK}${CITY}${COMMA_BREAK}${STATE}${ZIP_BREAK}` +
  `${ZIP_CODE}(?!${TRAILING_MEASUREMENT_UNIT}))`;

/**
 * {@link CAPITALISED_STATE_AND_ZIP_AHEAD} or {@link LOWERCASE_STATE_AND_ZIP_AHEAD}. Used only after
 * an everyday-word street type, where the type itself is evidence.
 */
const STATE_AND_ZIP_AHEAD = oneOf([CAPITALISED_STATE_AND_ZIP_AHEAD, LOWERCASE_STATE_AND_ZIP_AHEAD]);

/**
 * The break before a city that a capitalised state and a ZIP confirm: a {@link PART_BREAK}, or one
 * that also crosses a JSON-escaped line break ("…St\nIndianapolis, IN 46204" logged after double
 * serialisation). Only this strongly confirmed tail crosses an escaped break; see {@link WHITESPACE}.
 */
const CONFIRMED_CITY_BREAK = oneOf([
  `${STREET_GAP_CHARACTER}*,${STREET_GAP_CHARACTER}*`,
  QUERY_FIELD_BREAK,
  SPACE,
]);

/**
 * A city of up to five words in any case, on the same or the next line, when a capitalised state
 * and a ZIP follow (", Fort Wayne North Ridge Heights, IN 46808", "\nIndianapolis, IN 46204"),
 * across an escaped line break too; or a city of up to three words in any case when a state or
 * ZIP confirms it (", fort wayne, in 46808"); otherwise only a capitalised city of up to three
 * words after a comma or a space (", Fort Wayne", " INDIANAPOLIS", "&city=Carmel"). The confirmed
 * forms are tried first, so ", Fort wayne, In 46808" goes whole instead of stopping after "Fort".
 * Lowercase words after an address with nothing to confirm them ("…St, which failed") stay, and so
 * do the words past the third of an unconfirmed city ("…St, Old Fort Wayne Heights" keeps
 * "Heights"): accepted residuals (M1-11).
 */
const CITY_PART = oneOf([
  `${CONFIRMED_CITY_BREAK}${CITY_UP_TO_FIVE_WORDS}(?=${PART_BREAK}${CAPITALISED_STATE}${ZIP_BREAK}${ZIP_CODE})`,
  `${PART_BREAK}${CITY}${STATE_OR_ZIP_AHEAD}`,
  `${COMMA_BREAK}${CAPITALISED_CITY}`,
  `${INLINE_SPACE}${CAPITALISED_CITY}`,
]);
/** A capitalised state (", IN", " Indiana", "&state=IN"), or one in any case before a ZIP (", in 46204"). */
const STATE_PART = oneOf([
  `${PART_BREAK}${CAPITALISED_STATE}`,
  `${PART_BREAK}${STATE}(?=${ZIP_BREAK}${ZIP_CODE})`,
]);
const ZIP_PART = `${ZIP_BREAK}${ZIP_CODE}`;
const COUNTRY_PART =
  String.raw`\s*(?:,\s*)?` +
  anyCase(String.raw`(?:USA|U\.S\.A\.?|United\s+States(?:\s+of\s+America)?)`) +
  TOKEN_END;
/** Everything after the street and unit: optional city, state, ZIP (or ZIP+4) and country. */
const LOCALITY = `(?:${CITY_PART})?(?:${STATE_PART})?(?:${ZIP_PART})?(?:${COUNTRY_PART})?`;

/** "SR 37", "US-31", "U.S. Highway 31", "State Road 37", "County Road 500", "CR 500". */
const ROUTE_NUMBER = `(?:\\s*-\\s*|${SPACE})#?\\d{1,4}[A-Za-z]?\\b`;
/** Up to two words before a route ("Old State Road 37"). */
const ROUTE_LEAD_WORDS = `(?:${STREET_NAME_WORD}${SPACE}){0,2}?`;
const UNAMBIGUOUS_ROUTE = anyCase(
  oneOf([
    String.raw`State\s+(?:Road|Rd|Route|Rte|Highway|Hwy)`,
    String.raw`S\.\s?R\.?`,
    String.raw`U\.?\s?S\.?(?:\s+(?:Highway|Hwy|Route|Rte))?`,
    String.raw`County\s+(?:Road|Rd|Route|Rte|Highway|Hwy)`,
    String.raw`Co\.?\s+(?:Road|Rd)`,
    String.raw`C\.?\s?R\.?`,
    'Highway',
    'Hwy',
    'Route',
    'Rte',
  ]),
);
/** `SR`: a State Road, but also Indiana's Senate Resolution ("2026 SR 37"). */
const AMBIGUOUS_ROUTE = anyCase('SR');
/**
 * Numbered routes, after `leadWords`. A leading direction ("12 N US-31", "5678 E SR 64") or an
 * unambiguous route name ("1234 State Road 37", "4500 US Highway 31") is enough. A bare `SR 37`
 * needs a trailing direction or a hyphen here; with a capitalised state and ZIP after it, it is an
 * {@link UNTYPED_STREET}.
 */
function routeStreet(leadWords: string): string {
  return oneOf([
    `${DIRECTIONAL}${SPACE}${leadWords}${oneOf([UNAMBIGUOUS_ROUTE, AMBIGUOUS_ROUTE])}${ROUTE_NUMBER}`,
    `${leadWords}${UNAMBIGUOUS_ROUTE}${ROUTE_NUMBER}`,
    `${leadWords}${AMBIGUOUS_ROUTE}${oneOf([
      `${ROUTE_NUMBER}(?=${SPACE}${DIRECTIONAL})`,
      String.raw`\s*-\s*\d{1,4}[A-Za-z]?\b`,
    ])}`,
  ]);
}
/** A numbered route, with up to two words before it ("1234 Old State Road 37"). */
const ROUTE_STREET = routeStreet(ROUTE_LEAD_WORDS);
/** Indiana's county grid: "7890 N 500 W". */
const GRID_STREET = String.raw`${DIRECTIONAL}${SPACE}\d{1,4}${SPACE}${DIRECTIONAL}`;
/**
 * An optional pre-direction, a name, and a street type: a distinctive type in any case ("101 w ohio
 * st"); an everyday-word type when capitalised ("1234 Deer Run") or followed by a state and ZIP
 * ("1234 deer run, carmel, in 46032").
 */
const NAMED_STREET =
  `(?:${DIRECTIONAL}${SPACE})?` +
  oneOf([
    `${STREET_NAME}${DISTINCTIVE_SUFFIX}`,
    `${CAPITALISED_STREET_NAME}${CAPITALISED_EVERYDAY_SUFFIX}`,
    `${STREET_NAME}${EVERYDAY_SUFFIX}${STATE_AND_ZIP_AHEAD}`,
  ]);
/**
 * Words that follow a count in log lines ("7 pages", "3 times", "100 items"). A typeless street
 * confirmed only by the lowercase rule never starts with one (M1-11 fix pass): with nothing but
 * commas, a lowercase "in" and five digits as evidence, "fetched 7 pages, ok, in 20500 ms",
 * "checked 100 items, in progress, in 12345" and "loaded 3 rows, de, in 19901" are progress lines,
 * not addresses. The check reads the first word after the number, or the second when an adjective
 * sits between ("fetched 7 new pages, ok, in 20500"). Kept short and to log vocabulary, this
 * repository's domain nouns included (legislators, sponsorships, districts, …); no street is named
 * "Pages" or "Retries".
 */
const LOG_COUNT_NOUNS = [
  'times',
  'pages',
  'items',
  'rows',
  'bills',
  'votes',
  'members',
  'files',
  'records',
  'requests',
  'attempts',
  'retries',
  'bytes',
  'lines',
  'entries',
  'errors',
  'warnings',
  'runs',
  'days',
  'hours',
  'minutes',
  'seconds',
  'ms',
  'tries',
  'legislators',
  'sponsorships',
  'actions',
  'districts',
  'positions',
  'summaries',
  'versions',
  'digests',
  'roles',
  'terms',
  'people',
] as const;
/** A log count noun, optionally after one adjective ("pages", "new pages"). */
const LOG_COUNT_NOUN = `(?:${STREET_NAME_WORD}${SPACE})?${anyCase(oneOf(LOG_COUNT_NOUNS))}${TOKEN_END}`;
/** One to five words of a typeless street name. */
const UNTYPED_STREET_NAME = `${STREET_NAME_WORD}(?:${SPACE}${STREET_NAME_WORD}){0,4}?`;
/**
 * A street with no street type, only when a capitalised state and a ZIP follow it ("200 W
 * Washington, Indianapolis, IN 46204"), or a city set off by commas and a lowercase state and ZIP
 * ("1600 pennsylvania, washington, dc 20500") when the street does not start with a log count noun
 * and the ZIP is not a measurement. Without commas and a ZIP a typeless lowercase street reads the
 * same as prose ("processed 1600 records 20500 ms"), so "1600 pennsylvania washington dc" and "1600
 * pennsylvania 20500" stay: accepted residuals (M1-11).
 */
const UNTYPED_STREET =
  `(?:${DIRECTIONAL}${SPACE})?` +
  oneOf([
    `${UNTYPED_STREET_NAME}${CAPITALISED_STATE_AND_ZIP_AHEAD}`,
    `(?!${LOG_COUNT_NOUN})${UNTYPED_STREET_NAME}${LOWERCASE_STATE_AND_ZIP_AHEAD}`,
  ]);
/**
 * Street evidence strong enough to beat a legislative number prefix, read from the house number on:
 * a named street with an abbreviated type in any case ("5 main st", "200 W WASHINGTON ST") or a
 * spelled-out type capitalised ("1600 Pennsylvania Avenue"); a numbered route right after the number
 * ("1234 State Road 37", "5678 E SR 64"); a county grid ("7890 N 500 W"); or any street followed by
 * a state and ZIP. Not enough on its own: an everyday-word type ("HB 1001 Do Pass") or a spelled-out
 * type in lower case ("SB 5 State highway matters"), which is how committee reports and bill titles
 * read.
 */
const STRONG_STREET = oneOf([
  `(?:${DIRECTIONAL}${SPACE})?${STREET_NAME}${STRONG_SUFFIX}`,
  routeStreet(''),
  GRID_STREET,
  `${NAMED_STREET}${STATE_AND_ZIP_AHEAD}`,
  UNTYPED_STREET,
]);

/**
 * Where a house number may start: at a token boundary, not inside a dashed, dotted or timed number
 * ("57-41", "IC 9-21-5-2", "12:30"), and not right after a legislative number prefix ("HB 1001",
 * "Roll Call 123", "Public Law 118-5") unless a {@link STRONG_STREET} follows. Street evidence beats
 * prefix evidence, so "Bill 200 W Washington St" and "JOHN SMITH SR 200 W WASHINGTON ST" are
 * addresses. Written as "not (after a prefix and not before a strong street)", so the street
 * evidence is only read at the rare numbers that follow a prefix, never at every position.
 */
const HOUSE_NUMBER_START =
  String.raw`\b(?<!\d[-./:])` +
  `(?!(?<=\\b${LEGISLATIVE_NUMBER_PREFIX}\\.?${STREET_GAP_CHARACTER}{0,3})` +
  `(?!${HOUSE_NUMBER}${SPACE}${STRONG_STREET}))`;

const STREET_ADDRESS =
  `${HOUSE_NUMBER_START}${HOUSE_NUMBER}${SPACE}` +
  `${oneOf([ROUTE_STREET, GRID_STREET, NAMED_STREET, UNTYPED_STREET])}${POST_DIRECTIONAL}${UNITS}${LOCALITY}`;
/** "PO Box 7083", "P.O. Box 123", "Post Office Box 9". */
const PO_BOX_ADDRESS =
  anyCase(String.raw`\b(?:P\.?\s?O\.?\s*Box|Post\s+Office\s+Box)`) +
  String.raw`\s*#?\s*\d{1,6}\b` +
  LOCALITY;
const BOX_NUMBER = anyCase('Box') + String.raw`\s*#?\s*\d{1,6}\b`;
/** "RR 2 Box 14", "Rural Route 3, Box 120", "HC 1 Box 5". */
const RURAL_ROUTE_ADDRESS =
  oneOf([
    anyCase(String.raw`\b(?:R\.?\s?R\.?|Rural\s+Route|R\.?\s?F\.?\s?D\.?)`) +
      String.raw`\s*#?\s*\d{1,4}\b` +
      `(?:${PART_BREAK}${BOX_NUMBER})?`,
    anyCase(String.raw`\b(?:H\.?\s?C\.?|Highway\s+Contract)`) +
      String.raw`\s*#?\s*\d{1,4}` +
      `${PART_BREAK}${BOX_NUMBER}`,
  ]) + LOCALITY;

/**
 * House numbers spelled out, any case: units, teens, tens, `hundred` and `thousand` ("One Hundred",
 * "sixteen hundred", "Twenty-One"). Longest first, so "seventeen" is not read as "seven".
 */
const HOUSE_NUMBER_WORDS = [
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'thousand',
  'hundred',
  'eleven',
  'twelve',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
  'three',
  'seven',
  'eight',
  'four',
  'five',
  'nine',
  'one',
  'two',
  'six',
  'ten',
] as const;
/** Words that make up a spelled-out house number (up to four of them). */
const MAX_HOUSE_NUMBER_WORDS = 4;
const HOUSE_NUMBER_WORD = `${anyCase(oneOf(HOUSE_NUMBER_WORDS))}${TOKEN_END}`;
/** One to four spelled-out number words, then the gap before the street. */
const SPELLED_HOUSE_NUMBER =
  `${HOUSE_NUMBER_WORD}(?:(?:-|${SPACE})${HOUSE_NUMBER_WORD}){0,${MAX_HOUSE_NUMBER_WORDS - 1}}` +
  SPACE;
/**
 * "One Hundred Main Street", "Twelve Oak St, Carmel, IN 46032", "one Main St": one to four number
 * words, then a named street with a distinctive type (abbreviated in any case, or `Street`,
 * `Avenue`, `Boulevard`, `Parkway`, `Highway`, `Terrace` in any case), and the same post-direction,
 * units and locality as a numeric address. When the number starts in capitals, any such street
 * counts. When it starts in lowercase, the street name must be capitalised, or a state and ZIP must
 * confirm it ("sixteen hundred pennsylvania avenue, washington, dc 20500"), because a lowercase
 * "one" is prose: "found one district in St. Joseph County", "one of the cosponsors is Dr. Jane
 * Doe" (M1-11 final pass). A distinctive type keeps titles such as "One Big Beautiful Bill" whole.
 * Accepted residuals (M1-11): an everyday-word type or no type ("One Microsoft Way"), and an
 * unconfirmed all-lowercase form ("sixteen hundred pennsylvania avenue"), are not enough;
 * "One Hundred St. Louis fans" is a known false positive.
 */
const SPELLED_HOUSE_NUMBER_ADDRESS =
  String.raw`\b` +
  oneOf([
    `(?=[A-Z])${SPELLED_HOUSE_NUMBER}(?:${DIRECTIONAL}${SPACE})?${STREET_NAME}${DISTINCTIVE_SUFFIX}`,
    `(?=[a-z])${SPELLED_HOUSE_NUMBER}(?:${DIRECTIONAL}${SPACE})?` +
      oneOf([
        `${CAPITALISED_STREET_NAME}${DISTINCTIVE_SUFFIX}`,
        `${STREET_NAME}${DISTINCTIVE_SUFFIX}${STATE_AND_ZIP_AHEAD}`,
      ]),
  ]) +
  `${POST_DIRECTIONAL}${UNITS}${LOCALITY}`;

/** A military post office and its "state": `APO`/`FPO`/`DPO`, then `AA`/`AE`/`AP`. */
const MILITARY_POST_OFFICE =
  `${anyCase(oneOf(['APO', 'FPO', 'DPO']))}${TOKEN_END}` +
  `${PART_BREAK}${anyCase(oneOf(['AA', 'AE', 'AP']))}${TOKEN_END}`;
/** "PSC 1234", "CMR 420 Box 99", "Unit 1234, Box 5": the lead of a military address. */
const MILITARY_UNIT_LEAD =
  anyCase(oneOf(['PSC', 'CMR', 'Unit'])) +
  String.raw`\s*#?\s*\d{1,6}\b` +
  `(?:${PART_BREAK}${BOX_NUMBER})?`;
/** "USS Fakeship", "USS Harry S Truman": a ship of one to three capitalised words. */
const MILITARY_SHIP_LEAD = `USS(?:${INLINE_SPACE}${CAPITALISED_STREET_NAME_WORD}){1,3}`;
/**
 * "PSC 1234 Box 56, APO AE 09012", "USS Fakeship, FPO AA 34090", "APO AP 96202": anchored on the
 * military post office, its `AA`/`AE`/`AP` and a ZIP, in any case, with an optional unit or ship
 * lead. Without the anchor, "Unit 1234 Box 5" is not an address, because "Unit 5" is ordinary log
 * text.
 */
const MILITARY_ADDRESS =
  `\\b(?:${oneOf([MILITARY_UNIT_LEAD, MILITARY_SHIP_LEAD])}${PART_BREAK})?` +
  `${MILITARY_POST_OFFICE}${ZIP_BREAK}${ZIP_CODE}`;

/**
 * A US street address anywhere in a string, with its whole tail: house number, optional
 * pre-direction, street name and type (or a numbered route, or an Indiana grid address), optional
 * post-direction, up to two units, and optional city, state, ZIP+4 and country; or a PO Box or rural
 * route with the same tail; or a house number spelled out before a distinctive street type; or a
 * military address (PSC, CMR, Unit or ship, then APO/FPO/DPO). Deliberately greedy around a real street: a false positive costs a few
 * words of a log line, a false negative leaks a resident's address. Deliberately strict about what
 * starts one, so identifiers (bills, roll calls, districts, dates, hashes) stay intact, except that
 * a strong street after a legislative number prefix wins ("Bill 200 W Washington St").
 *
 * Global. Compiled case-sensitively, with the parts that match in any case spelled out as
 * `[Ss][Tt]`, so capitalisation rules are exact. It has no capturing groups. Its `lastIndex` makes
 * `test()` and `exec()` stateful, so use {@link scrubStreetAddresses} rather than matching with it
 * directly.
 */
export const STREET_ADDRESS_PATTERN: RegExp = new RegExp(
  oneOf([
    STREET_ADDRESS,
    SPELLED_HOUSE_NUMBER_ADDRESS,
    PO_BOX_ADDRESS,
    RURAL_ROUTE_ADDRESS,
    MILITARY_ADDRESS,
  ]),
  'g',
);

/** True when a log key must be dropped wherever it appears (`address`, `matchedAddress`, `lat`, `zip`, …). */
export function isLocationKey(key: string): boolean {
  return LOCATION_KEY_PATTERN.test(key);
}

/** Every match of {@link STREET_ADDRESS_PATTERN} in `text`, as spans of `text`. One pattern pass. */
function findStreetAddressSpans(text: string, meter: WorkMeter): readonly SourceSpan[] {
  meter.count('pattern-pass', 1);
  meter.count('pattern-pass-code-unit', text.length);
  // `replace` always scans a global pattern from index 0 and leaves no `lastIndex` behind, and,
  // unlike `matchAll`, does not clone the (large) pattern on every call. The pattern has no
  // capturing groups, so the replacer's second argument is the match offset.
  const spans: SourceSpan[] = [];
  text.replace(STREET_ADDRESS_PATTERN, (match: string, offset: number): string => {
    spans.push({ start: offset, end: offset + match.length });
    return match;
  });
  return spans;
}

/** Sorted, with overlapping and touching spans merged into one. */
function mergeSpans(spans: readonly SourceSpan[]): readonly SourceSpan[] {
  const sorted = [...spans].sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: SourceSpan[] = [];
  for (const span of sorted) {
    const previous = merged.at(-1);
    if (previous !== undefined && span.start <= previous.end) {
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, span.end) };
    } else {
      merged.push(span);
    }
  }
  return merged;
}

/** `text` with each of the sorted, disjoint `spans` replaced by the address placeholder. */
function replaceSpans(text: string, spans: readonly SourceSpan[]): string {
  const { output, cursor } = spans.reduce(
    (progress, span) => ({
      output: `${progress.output}${text.slice(progress.cursor, span.start)}${REDACTED_ADDRESS_PLACEHOLDER}`,
      cursor: span.end,
    }),
    { output: '', cursor: 0 },
  );
  return `${output}${text.slice(cursor)}`;
}

/**
 * Replaces every street address (not the whole string) with the placeholder, so stacks and messages
 * keep their useful remainder. The pattern also runs over the normalised forms of the string
 * (percent-encoding, `+`, `%uXXXX`, HTML character references, JSON-escaped whitespace, and one
 * more layer of any of them), and a match there replaces the encoded characters it came from, so
 * `?q=200%20W%20Washington%20St` loses the address and keeps the rest of the URL byte for byte.
 * `meter` (default: none) is told the pattern passes and normalisation work; it never changes the
 * result.
 */
export function scrubStreetAddresses(text: string, meter: WorkMeter = NO_WORK_METER): string {
  const spans = [
    ...findStreetAddressSpans(text, meter),
    ...normalisedViews(text, meter).flatMap((view) =>
      findStreetAddressSpans(view.text, meter).map((span) =>
        sourceSpanOf(view, span.start, span.end),
      ),
    ),
  ];
  return spans.length === 0 ? text : replaceSpans(text, mergeSpans(spans));
}

function redactAtDepth(value: unknown, depth: number, meter: WorkMeter): unknown {
  meter.count('record-value', 1);
  if (typeof value === 'string') {
    return scrubStreetAddresses(value, meter);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (depth >= MAX_REDACTION_DEPTH) {
    return REDACTED_DEPTH_PLACEHOLDER;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => redactAtDepth(item, depth + 1, meter));
  }
  const keptEntries = Object.entries(value)
    .filter(([key]) => !isLocationKey(key))
    .map(([key, entryValue]): readonly [string, unknown] => [
      scrubStreetAddresses(key, meter),
      redactAtDepth(entryValue, depth + 1, meter),
    ]);
  return Object.fromEntries(withDistinctKeys(keptEntries, meter));
}

/** A duplicate key's numbered spelling (`key (3)`) and the number in it. */
interface NumberedKey {
  readonly spelling: string;
  readonly duplicateNumber: number;
}

/**
 * The first numbered spelling of `key` that is not in `taken`, trying `key (n)` for n counting up
 * from `firstCandidateNumber`. `meter` hears of each spelling tried.
 */
function firstFreeNumberedKey(
  key: string,
  taken: ReadonlySet<string>,
  firstCandidateNumber: number,
  meter: WorkMeter,
): NumberedKey {
  for (let duplicateNumber = firstCandidateNumber; ; duplicateNumber += 1) {
    meter.count('duplicate-key-probe', 1);
    const spelling = `${key} (${duplicateNumber})`;
    if (!taken.has(spelling)) {
      return { spelling, duplicateNumber };
    }
  }
}

/**
 * Keys scrubbed to the same text (two address keys both become the placeholder) would overwrite
 * each other in the output object; later ones are numbered instead, so no value silently vanishes.
 * Only scrubbed keys can collide: a kept key containing the placeholder would contain `address`,
 * which the key rule has already removed. Each duplicate takes the lowest free number, skipping a
 * spelling already present (after a literal `key (2)`, the next duplicate is `key (3)`).
 *
 * Numbering is linear in the number of keys: each base key remembers the next number to try, and
 * every number below it is already taken (spellings are never released), so no search restarts
 * at `(2)`. Restarting made thousands of same-text keys cost seconds inside the synchronous log
 * hook. The local set and map are the only mutable state and never escape; a `Map`, not an
 * object, so a key such as `__proto__` is an ordinary entry.
 */
function withDistinctKeys(
  entries: readonly (readonly [string, unknown])[],
  meter: WorkMeter,
): readonly (readonly [string, unknown])[] {
  const taken = new Set<string>();
  const nextDuplicateNumberByKey = new Map<string, number>();
  return entries.map(([key, entryValue]): readonly [string, unknown] => {
    if (!taken.has(key)) {
      taken.add(key);
      return [key, entryValue];
    }
    const numberedKey = firstFreeNumberedKey(
      key,
      taken,
      nextDuplicateNumberByKey.get(key) ?? FIRST_DUPLICATE_KEY_NUMBER,
      meter,
    );
    taken.add(numberedKey.spelling);
    nextDuplicateNumberByKey.set(key, numberedKey.duplicateNumber + 1);
    return [numberedKey.spelling, entryValue];
  });
}

/**
 * Pure. Returns a copy of a JSON-shaped value with location keys dropped at any depth and every
 * string, keys included, scrubbed of street addresses (a key that scrubs to the same text as an
 * earlier one is numbered, `[redacted-address] (2)`). Arrays are recursed; nesting deeper than
 * {@link MAX_REDACTION_DEPTH} is replaced by a placeholder rather than emitted unscanned.
 * Not idempotent: a second pass drops every key the first pass scrubbed, because the placeholder
 * contains `address`; production redacts each line exactly once, in the logger's `streamWrite`
 * hook ({@link redactSerializedLogLine}). `meter` (default: none) is told the values visited, the
 * duplicate-key spellings tried, and the scrubbing work; it never changes the result.
 */
export function redactLogRecord(value: unknown, meter: WorkMeter = NO_WORK_METER): unknown {
  return redactAtDepth(value, 0, meter);
}

/**
 * pino `hooks.streamWrite`: sees the fully serialised line (bindings, `msg`, `err`), so it is the one
 * place redaction cannot be bypassed. Unparseable input falls back to scrubbing the raw text.
 * `meter` (default: none) is told the redaction work; it never changes the result.
 */
export function redactSerializedLogLine(line: string, meter: WorkMeter = NO_WORK_METER): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // Not JSON (pino only writes JSON, so this is defensive): scrub the text as-is.
    return scrubStreetAddresses(line, meter);
  }
  return `${JSON.stringify(redactLogRecord(parsed, meter))}\n`;
}
