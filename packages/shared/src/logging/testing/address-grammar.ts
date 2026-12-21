import type { SeededRandom } from '../../testing/seeded-random.js';
import { type BillTitleSample, billDisplayForm } from './bill-title-samples.js';

/**
 * The grammars behind the redaction fuzz test (M1-11, design §8.1): synthetic street addresses of
 * every form the scrubber is meant to catch, and innocent log lines it must leave byte for byte.
 * Every address is invented from public Indiana street and place names and made-up numbers; none is
 * a resident's address. Pure: every choice comes from the {@link SeededRandom} passed in.
 *
 *   case        := prefix address suffix                        (then one encoding)
 *   address     := numeric | spelled | military
 *   numeric     := house street [unit] [locality]
 *   spelled     := numword{1,3} named-distinctive [unit] [locality | locality-confirmed]
 *   street      := [dir] name{1,3} distinctive-type             (any letter case)
 *                | [dir] Name{1,2} Everyday-type + locality-confirmed
 *                | Name{1,2} (typeless)          + locality-confirmed
 *                | "State Road" n | "US-" n | dir n dir        (routes, grid)
 *   unit        := ", Apt " n | " Suite " n | " #" n
 *   locality    := break City{1,3} [", " STATE [" " ZIP]] | break City{4,5} ", " STATE " " ZIP
 *   locality-confirmed := ", " City{1,5} ", " STATE " " ZIP     (lowercase only with a city of 1-3)
 *   break       := ", " | real "\n" | escaped "\n"              (escaped only before City + STATE + ZIP)
 *   military    := [lead ", "] ("APO"|"FPO"|"DPO") " " ("AA"|"AE"|"AP") " " zip
 *   letter case := as written | UPPER | lower                   (lower only where a rule allows it)
 *
 * Lowercase is generated only where the scrubber's evidence rules still hold in lowercase: no
 * four- or five-word city, no escaped break (both need a capitalised state), no ship lead. An escaped
 * break is never combined with double percent-encoding, which needs a third decoding round (accepted
 * residual #4), and a real line break counts as escaped once the case is double-serialised.
 */

/** How a generated case is encoded before it is scrubbed. */
export const FUZZ_ENCODINGS = [
  'none',
  'percent-once',
  'percent-twice',
  'form',
  'nbsp',
  'double-serialised',
] as const;

export type FuzzEncoding = (typeof FUZZ_ENCODINGS)[number];

/** One generated address case: the text is `prefix + address + suffix`. */
export interface GeneratedAddressCase {
  readonly prefix: string;
  readonly address: string;
  readonly suffix: string;
  /** Words and numbers of the address that must not survive scrubbing (compared case-insensitively). */
  readonly sensitiveTokens: readonly string[];
}

/** Benign text before an address: no digits, number words, street, city or legislative words. */
const CONTEXT_PREFIXES = [
  '',
  'lookup failed for ',
  'geocoder echoed ',
  'matched ',
  'input: ',
  'resident typed "',
  'could not resolve ',
  'retrying with ',
  'q=',
] as const;

/** Benign text after an address: no digits. */
const CONTEXT_SUFFIXES = ['', ' (retrying)', '; giving up', '" rejected', ' -- no match'] as const;

/** Public Indiana street names; none is a street type, directional, state, or number word. */
const STREET_NAMES = [
  'Washington',
  'Meridian',
  'Calhoun',
  'Deer',
  'Sunset',
  'Oak',
  'Maple',
  'Walnut',
  'Market',
  'Delaware',
  'Pennsylvania',
  'Monroe',
  'Jefferson',
  'Lincoln',
  'Kessler',
  'Keystone',
  'College',
  'Allisonville',
  'Spring',
  'Cedar',
  'Harrison',
] as const;

const DIRECTIONALS = ['N', 'S', 'E', 'W', 'North', 'South', 'NE', 'SW'] as const;

/** Street types that count in any letter case. */
const DISTINCTIVE_TYPES = [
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
  'Street',
  'Avenue',
  'Boulevard',
  'Parkway',
  'Highway',
  'Terrace',
] as const;

/** Street types that are also everyday words. */
const EVERYDAY_TYPES = [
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

/** Real Indiana places of one to three words. */
const SHORT_CITIES = [
  ['Indianapolis'],
  ['Carmel'],
  ['Fort', 'Wayne'],
  ['Terre', 'Haute'],
  ['West', 'Lafayette'],
  ['Bloomington'],
  ['Muncie'],
  ['Evansville'],
  ['Zionsville'],
  ['Noblesville'],
  ['French', 'Lick'],
  ['Santa', 'Claus'],
  ['Kokomo'],
  ['Elkhart'],
] as const;

/** Invented places of four and five words (residual #6). */
const LONG_CITIES = [
  ['Fort', 'Wayne', 'North', 'Ridge', 'Heights'],
  ['Old', 'Fort', 'Wayne', 'Heights'],
  ['Port', 'Lake', 'Fall', 'Creek', 'Commons'],
  ['Little', 'Sugar', 'Creek', 'Landing'],
] as const;

/** States and a plausible ZIP prefix for each. */
const STATES_WITH_ZIP_PREFIXES = [
  ['IN', '46'],
  ['IN', '47'],
  ['OH', '43'],
  ['IL', '60'],
  ['KY', '40'],
  ['MI', '48'],
  ['DC', '20'],
] as const;

const SPELLED_UNITS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const SPELLED_TEENS = ['Ten', 'Eleven', 'Twelve', 'Thirteen', 'Sixteen', 'Nineteen'];
const SPELLED_TENS = ['Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const MILITARY_POST_OFFICES = ['APO', 'FPO', 'DPO'] as const;
/** Each military "state" and the ZIP prefix it uses. */
const MILITARY_STATES_WITH_ZIP_PREFIXES = [
  ['AE', '09'],
  ['AA', '340'],
  ['AP', '96'],
] as const;
/** Invented ship names. */
const SHIP_NAMES = ['Fakeship', 'Notaboat', 'Exemplar', 'Placeholder'] as const;

/** The breaks a locality may start with. */
const LOCALITY_BREAKS = ['comma', 'newline', 'escaped-newline'] as const;
type LocalityBreak = (typeof LOCALITY_BREAKS)[number];

const LOCALITY_BREAK_TEXT: Readonly<Record<LocalityBreak, string>> = {
  comma: ', ',
  newline: '\n',
  'escaped-newline': '\\n',
};

const LETTER_CASES = ['as-written', 'upper', 'lower'] as const;
type LetterCase = (typeof LETTER_CASES)[number];

/** A part of an address, with what it adds to the sensitive tokens and whether lowercase is safe. */
interface AddressPart {
  readonly text: string;
  readonly sensitiveTokens: readonly string[];
  readonly allowsLowercase: boolean;
}

const EMPTY_PART: AddressPart = { text: '', sensitiveTokens: [], allowsLowercase: true };

function joinParts(parts: readonly AddressPart[]): AddressPart {
  return {
    text: parts.map((part) => part.text).join(''),
    sensitiveTokens: parts.flatMap((part) => part.sensitiveTokens),
    allowsLowercase: parts.every((part) => part.allowsLowercase),
  };
}

/** A whole number with exactly `digits` digits and no leading zero. */
function numberWithDigits(random: SeededRandom, digits: number): string {
  const lowest = 10 ** (digits - 1);
  return String(lowest + random.integerBelow(9 * lowest));
}

/** `digits` random decimal digits (leading zeros allowed). */
function digitString(random: SeededRandom, digits: number): string {
  return Array.from({ length: digits }, () => String(random.integerBelow(10))).join('');
}

function houseNumber(random: SeededRandom): AddressPart {
  const digits = numberWithDigits(random, 2 + random.integerBelow(4));
  const text = random.chance(1, 6) ? `${digits}${random.pick(['A', 'B', 'C'])}` : digits;
  return { text, sensitiveTokens: [text], allowsLowercase: true };
}

function streetNameWords(random: SeededRandom, maximumWords: number): readonly string[] {
  return Array.from({ length: 1 + random.integerBelow(maximumWords) }, () =>
    random.pick(STREET_NAMES),
  );
}

function optionalDirectional(random: SeededRandom): string {
  return random.chance(1, 3) ? `${random.pick(DIRECTIONALS)} ` : '';
}

/** ", Apt 4", " Suite 300", " #12", or nothing. */
function optionalUnit(random: SeededRandom): AddressPart {
  if (!random.chance(1, 3)) {
    return EMPTY_PART;
  }
  const unitNumber = numberWithDigits(random, 1 + random.integerBelow(3));
  const designator = random.pick([', Apt ', ' Suite ', ' #']);
  return { text: `${designator}${unitNumber}`, sensitiveTokens: [], allowsLowercase: true };
}

function stateAndZip(random: SeededRandom): { readonly state: string; readonly zip: string } {
  const [state, zipPrefix] = random.pick(STATES_WITH_ZIP_PREFIXES);
  const zip = `${zipPrefix}${digitString(random, 5 - zipPrefix.length)}`;
  return { state, zip: random.chance(1, 5) ? `${zip}-${digitString(random, 4)}` : zip };
}

/**
 * The break before a city. An escaped break only before a city a capitalised state and ZIP confirm,
 * and never under double percent-encoding.
 */
function localityBreak(
  random: SeededRandom,
  confirmedByStateAndZip: boolean,
  encoding: FuzzEncoding,
): LocalityBreak {
  const allowed = LOCALITY_BREAKS.filter(
    (candidate) =>
      candidate !== 'escaped-newline' || (confirmedByStateAndZip && encoding !== 'percent-twice'),
  );
  return random.pick(allowed);
}

/** A real break becomes an escaped one when the whole case is serialised twice. */
function breakIsEscaped(localityBreakKind: LocalityBreak, encoding: FuzzEncoding): boolean {
  return (
    localityBreakKind === 'escaped-newline' ||
    (localityBreakKind === 'newline' && encoding === 'double-serialised')
  );
}

/** `break City{1,3} [", " STATE [" " ZIP]]` or `break City{4,5} ", " STATE " " ZIP`, or nothing. */
function optionalLocality(random: SeededRandom, encoding: FuzzEncoding): AddressPart {
  if (!random.chance(2, 3)) {
    return EMPTY_PART;
  }
  const long = random.chance(1, 4);
  const cityWords = long ? random.pick(LONG_CITIES) : random.pick(SHORT_CITIES);
  const tail = long ? 'state-and-zip' : random.pick(['none', 'state', 'state-and-zip'] as const);
  const confirmed = tail === 'state-and-zip';
  const breakKind = localityBreak(random, confirmed, encoding);
  const { state, zip } = stateAndZip(random);
  const tailText = tail === 'none' ? '' : tail === 'state' ? `, ${state}` : `, ${state} ${zip}`;
  return {
    text: `${LOCALITY_BREAK_TEXT[breakKind]}${cityWords.join(' ')}${tailText}`,
    // City words and the ZIP are only asserted gone when a state and a ZIP confirm the city.
    sensitiveTokens: confirmed ? [...cityWords, zip] : [],
    allowsLowercase: !long && !breakIsEscaped(breakKind, encoding),
  };
}

/** `", " City{1,5} ", " STATE " " ZIP`: what an everyday-type or typeless street needs. */
function confirmedLocality(random: SeededRandom): AddressPart {
  const long = random.chance(1, 4);
  const cityWords = long ? random.pick(LONG_CITIES) : random.pick(SHORT_CITIES);
  const { state, zip } = stateAndZip(random);
  return {
    text: `, ${cityWords.join(' ')}, ${state} ${zip}`,
    sensitiveTokens: [...cityWords, zip],
    allowsLowercase: !long,
  };
}

/** A named street with a distinctive type: `[dir] name{1,3} type`. */
function distinctiveStreet(random: SeededRandom): AddressPart {
  const nameWords = streetNameWords(random, 3);
  return {
    text: `${optionalDirectional(random)}${nameWords.join(' ')} ${random.pick(DISTINCTIVE_TYPES)}`,
    sensitiveTokens: nameWords,
    allowsLowercase: true,
  };
}

/** Route and grid streets: "State Road 37", "US-31", "N 500 W". */
function routeStreet(random: SeededRandom): AddressPart {
  const routeNumber = numberWithDigits(random, 1 + random.integerBelow(3));
  const form = random.pick(['state-road', 'us', 'grid'] as const);
  const text =
    form === 'state-road'
      ? `State Road ${routeNumber}`
      : form === 'us'
        ? `US-${routeNumber}`
        : `${random.pick(['N', 'S'])} ${routeNumber} ${random.pick(['E', 'W'])}`;
  return { text, sensitiveTokens: [routeNumber], allowsLowercase: true };
}

/** `house street [unit] [locality]`, the street of one of the four kinds above. */
function numericAddress(random: SeededRandom, encoding: FuzzEncoding): AddressPart {
  const house = houseNumber(random);
  const kind = random.pick([
    'distinctive',
    'distinctive',
    'everyday',
    'typeless',
    'route',
  ] as const);
  if (kind === 'everyday' || kind === 'typeless') {
    const nameWords = streetNameWords(random, 2);
    const typeText = kind === 'everyday' ? ` ${random.pick(EVERYDAY_TYPES)}` : '';
    const directional = kind === 'everyday' ? optionalDirectional(random) : '';
    const street: AddressPart = {
      text: `${directional}${nameWords.join(' ')}${typeText}`,
      sensitiveTokens: nameWords,
      allowsLowercase: true,
    };
    return joinParts([
      house,
      { ...EMPTY_PART, text: ' ' },
      street,
      optionalUnit(random),
      confirmedLocality(random),
    ]);
  }
  const street = kind === 'route' ? routeStreet(random) : distinctiveStreet(random);
  return joinParts([
    house,
    { ...EMPTY_PART, text: ' ' },
    street,
    optionalUnit(random),
    optionalLocality(random, encoding),
  ]);
}

/** One to three number words: "Twelve", "One Hundred", "Twenty-One", "Sixteen Hundred". */
function spelledHouseNumber(random: SeededRandom): AddressPart {
  const form = random.pick(['unit', 'teen', 'tens-unit', 'hundreds', 'tens-unit-hundred'] as const);
  const words =
    form === 'unit'
      ? [random.pick(SPELLED_UNITS)]
      : form === 'teen'
        ? [random.pick(SPELLED_TEENS)]
        : form === 'tens-unit'
          ? [`${random.pick(SPELLED_TENS)}-${random.pick(SPELLED_UNITS)}`]
          : form === 'hundreds'
            ? [random.pick([...SPELLED_UNITS, ...SPELLED_TEENS]), 'Hundred']
            : [random.pick(SPELLED_UNITS), 'Hundred', random.pick(SPELLED_TENS)];
  const text = words.join(' ');
  return { text, sensitiveTokens: text.split(/[ -]/), allowsLowercase: true };
}

/**
 * A spelled number in lowercase needs a capitalised street name or a confirmed locality, so the
 * all-lowercase form is generated only with `", " city{1,3} ", " state " " zip`; any other locality
 * forbids lowercase.
 */
function spelledAddress(random: SeededRandom, encoding: FuzzEncoding): AddressPart {
  const locality = random.chance(1, 2)
    ? confirmedLocality(random)
    : { ...optionalLocality(random, encoding), allowsLowercase: false };
  return joinParts([
    spelledHouseNumber(random),
    { ...EMPTY_PART, text: ' ' },
    distinctiveStreet(random),
    optionalUnit(random),
    locality,
  ]);
}

/** `[lead ", "] APO|FPO|DPO AA|AE|AP zip`. */
function militaryAddress(random: SeededRandom): AddressPart {
  const [militaryState, zipPrefix] = random.pick(MILITARY_STATES_WITH_ZIP_PREFIXES);
  const zip = `${zipPrefix}${digitString(random, 5 - zipPrefix.length)}`;
  const anchor = `${random.pick(MILITARY_POST_OFFICES)} ${militaryState} ${zip}`;
  const unitNumber = numberWithDigits(random, 3 + random.integerBelow(2));
  const boxNumber = numberWithDigits(random, 1 + random.integerBelow(3));
  const lead = random.pick(['none', 'psc', 'psc-box', 'cmr', 'unit', 'ship'] as const);
  if (lead === 'none') {
    return { text: anchor, sensitiveTokens: [zip], allowsLowercase: true };
  }
  if (lead === 'ship') {
    const shipWords = Array.from({ length: 1 + random.integerBelow(2) }, () =>
      random.pick(SHIP_NAMES),
    );
    return {
      text: `USS ${shipWords.join(' ')}, ${anchor}`,
      sensitiveTokens: [...shipWords, zip],
      allowsLowercase: false,
    };
  }
  const leadText =
    lead === 'psc'
      ? `PSC ${unitNumber}`
      : lead === 'psc-box'
        ? `PSC ${unitNumber}, Box ${boxNumber}`
        : lead === 'cmr'
          ? `CMR ${unitNumber} Box ${boxNumber}`
          : `Unit ${unitNumber} Box ${boxNumber}`;
  const boxTokens = lead === 'psc' ? [] : [boxNumber];
  return {
    text: `${leadText}, ${anchor}`,
    sensitiveTokens: [unitNumber, ...boxTokens, zip],
    allowsLowercase: true,
  };
}

/** `text` in `letterCase`, leaving each escaped line break (`\\n`) as written. */
function withLetterCase(text: string, letterCase: LetterCase): string {
  const escapedBreak = LOCALITY_BREAK_TEXT['escaped-newline'];
  return text
    .split(escapedBreak)
    .map((piece) =>
      letterCase === 'upper'
        ? piece.toUpperCase()
        : letterCase === 'lower'
          ? piece.toLowerCase()
          : piece,
    )
    .join(escapedBreak);
}

/** One address case for `encoding`, in a letter case its evidence rules allow. */
export function generateAddressCase(
  random: SeededRandom,
  encoding: FuzzEncoding,
): GeneratedAddressCase {
  const form = random.pick(['numeric', 'numeric', 'numeric', 'spelled', 'military'] as const);
  const address =
    form === 'numeric'
      ? numericAddress(random, encoding)
      : form === 'spelled'
        ? spelledAddress(random, encoding)
        : militaryAddress(random);
  const letterCase = random.pick(
    LETTER_CASES.filter((candidate) => candidate !== 'lower' || address.allowsLowercase),
  );
  return {
    prefix: random.pick(CONTEXT_PREFIXES),
    address: withLetterCase(address.text, letterCase),
    suffix: random.pick(CONTEXT_SUFFIXES),
    sensitiveTokens: address.sensitiveTokens,
  };
}

/** The whole text of a generated case. */
export function addressCaseText(generated: GeneratedAddressCase): string {
  return `${generated.prefix}${generated.address}${generated.suffix}`;
}

const BILL_PREFIXES = ['HB', 'SB', 'H.R.', 'S.', 'SR', 'H.Res.'] as const;
const ISO_TIMESTAMPS = [
  '2026-09-26T00:00:00Z',
  '2027-01-03T17:00:00.000Z',
  '2026-11-04T04:30:00Z',
] as const;

/** The longest display-form title used in an innocent line, so every line stays under 300 code units. */
const MAX_INNOCENT_TITLE_LENGTH = 160;
/** Lines join at most this many fragments. */
const MAX_INNOCENT_FRAGMENTS = 3;
/** Every innocent line is shorter than this. */
export const MAX_GENERATED_LINE_LENGTH = 300;

/** One innocent fragment: identifiers, counts and phrasing the scrubber must keep. */
function innocentFragment(random: SeededRandom, displayTitles: readonly string[]): string {
  const small = (): number => 1 + random.integerBelow(2_000);
  const fragments: readonly (() => string)[] = [
    () => `${random.pick(BILL_PREFIXES)} ${small()}`,
    () => random.pick(displayTitles),
    () => `roll call ${small()}`,
    () => `119-2-${String(random.integerBelow(1_000)).padStart(5, '0')}`,
    () => `IN-CD-${String(1 + random.integerBelow(9)).padStart(2, '0')}`,
    () => `GEOID 18${String(random.integerBelow(1_000)).padStart(3, '0')}`,
    () => random.pick(ISO_TIMESTAMPS),
    () => `attempt ${1 + random.integerBelow(4)} of ${4 + random.integerBelow(3)}`,
    () => `took ${small()} ms`,
    () => `${small()} votes needed to pass`,
    () => `${small()} bills this run`,
    () => `HB ${small()} Do Pass`,
    () => `SB ${small()} State highway matters`,
    () => '4 attempts, in 30000 ms',
    () => `Unit ${small()}`,
  ];
  return random.pick(fragments)();
}

/**
 * Display forms (`"<identifier> <title>"`) of recorded bills that the bill-title test classifies as
 * untouched (every identifier outside `alteredIdentifiers`, the pinned 6 and 12), short enough for
 * an innocent line. Taken from that classification rather than from the scrubber itself, so a
 * regression that alters one of them fails here as well as there.
 */
export function innocentDisplayTitles(
  samples: readonly BillTitleSample[],
  alteredIdentifiers: ReadonlySet<string>,
): readonly string[] {
  return samples
    .filter((sample) => !alteredIdentifiers.has(sample.identifier))
    .map(billDisplayForm)
    .filter((display) => display.length <= MAX_INNOCENT_TITLE_LENGTH);
}

/** One to three innocent fragments joined by "; " (a separator no address crosses). */
export function generateInnocentLine(
  random: SeededRandom,
  displayTitles: readonly string[],
): string {
  return Array.from({ length: 1 + random.integerBelow(MAX_INNOCENT_FRAGMENTS) }, () =>
    innocentFragment(random, displayTitles),
  ).join('; ');
}

/** `text` encoded as `encoding` (for `double-serialised`, a pino-shaped line whose `msg` is JSON text). */
export function encodeForFuzz(text: string, encoding: FuzzEncoding): string {
  switch (encoding) {
    case 'none':
      return text;
    case 'percent-once':
      return encodeURIComponent(text);
    case 'percent-twice':
      return encodeURIComponent(encodeURIComponent(text));
    case 'form':
      return text.replaceAll(' ', '+');
    case 'nbsp':
      return text.replaceAll(' ', '&nbsp;');
    case 'double-serialised':
      return `${JSON.stringify({ level: 30, msg: JSON.stringify({ note: text }) })}\n`;
  }
}

/** Reverses {@link encodeForFuzz} on scrubbed output, for checking what survived. */
export function decodeForCheck(scrubbed: string, encoding: FuzzEncoding): string {
  switch (encoding) {
    case 'none':
      return scrubbed;
    case 'percent-once':
      return decodeURIComponent(scrubbed);
    case 'percent-twice':
      return decodeURIComponent(decodeURIComponent(scrubbed));
    case 'form':
      return scrubbed.replaceAll('+', ' ');
    case 'nbsp':
      return scrubbed.replaceAll('&nbsp;', ' ');
    case 'double-serialised': {
      const line: unknown = JSON.parse(scrubbed);
      const message =
        typeof line === 'object' && line !== null && 'msg' in line ? line.msg : undefined;
      const inner: unknown = typeof message === 'string' ? JSON.parse(message) : undefined;
      if (typeof inner !== 'object' || inner === null || !('note' in inner)) {
        throw new Error('double-serialised output lost its msg.note shape');
      }
      return String(inner.note);
    }
  }
}
