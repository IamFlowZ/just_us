/**
 * The only way free text gets into the operator digest (M2-26 §3.4). The logger's redaction hook misses
 * IPs, keys, e-mail addresses, ZIP codes and hyphenated or lower-case addresses, so the digest has its
 * own rules. The result is a branded type: the renderer does not compile with an unchecked string.
 */
import { isIP } from 'node:net';
import type { RunStatus, SourceSystem } from '@just-us/db';
import { scrubStreetAddresses } from '@just-us/shared';
import { type OwnHosts, toStoredReferrerHost } from '../page-views/referrer-host.js';
import { toLatinLookAlikes } from './look-alike-letters.js';

declare const digestTextBrand: unique symbol;
/** ASCII, one line, and past a sanitiser of this file. The renderer accepts no other free text. */
export type DigestText = string & { readonly [digestTextBrand]: true };

/** What a redacted part becomes. */
export const REMOVED_PLACEHOLDER = '[removed]';
/** Longest input the redaction patterns see; the rest is dropped. */
const MAX_SCANNED_LENGTH = 500;
const MAX_PATH_LENGTH = 120;
const MAX_PERCENT_DECODE_PASSES = 3;
const TRUNCATION_MARK = '...';

/** The single place where a string becomes {@link DigestText}. */
function brand(text: string): DigestText {
  return text as DigestText;
}

const PERCENT_SEQUENCES = /(?:%[0-9a-f]{2})+/gi;

function decodePercentSequences(text: string): string {
  return text.replace(PERCENT_SEQUENCES, (sequence) => {
    try {
      return decodeURIComponent(sequence);
    } catch {
      return sequence;
    }
  });
}

/** Decodes `%20`, and `%2520`, without looping on hostile input. */
function decodeRepeatedly(text: string, passesLeft: number = MAX_PERCENT_DECODE_PASSES): string {
  const decoded = decodePercentSequences(text);
  return decoded === text || passesLeft <= 1 ? decoded : decodeRepeatedly(decoded, passesLeft - 1);
}

/** Zero-width and bidirectional characters: dropped, so that they cannot split a pattern in two. */
const INVISIBLE = /\p{Cf}/gu;
/** Control characters (line breaks too) and every kind of space. */
const NON_PRINTING = /[\p{C}\p{Z}]/gu;
const COMBINING_MARKS = /\p{M}/gu;
const NOT_ASCII = /[^ -~]/gu;
/** Signs our own QA texts use, spelled in ASCII. */
const ASCII_SPELLINGS: Readonly<Record<string, string>> = {
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
  '→': '->',
  '×': 'x',
  '·': '-',
  '–': '-',
  '—': '-',
  '−': '-',
  '‑': '-',
  '‐': '-',
  '’': "'",
  '‘': "'",
  '“': '"',
  '”': '"',
};

/**
 * One line of printable ASCII. NFKD folds compatibility forms exactly as NFKC does (full-width digits
 * become digits), and also splits accents off so that they can be dropped.
 */
function toAsciiLine(text: string): string {
  return toLatinLookAlikes(
    text
      .replace(/[≤≥≠→×·–—−‑‐’‘“”]/gu, (sign) => ASCII_SPELLINGS[sign] ?? '?')
      .normalize('NFKD')
      .replace(COMBINING_MARKS, ''),
  )
    .replace(INVISIBLE, '')
    .replace(NON_PRINTING, ' ')
    .replace(NOT_ASCII, '?');
}

const EMAIL_ADDRESS = /[^\s@<>()"',;:=]+@[^\s@<>()"',;:=]+/g;
/** Dotted or dashed: `203.0.113.7`, `203-0-113-7`. */
const IPV4_LIKE = /(?<!\d)\d{1,3}(?:[.-]\d{1,3}){3}(?!\d)/g;
const IPV6_CANDIDATE = /(?<![a-z0-9])[0-9a-f:.]*:[0-9a-f:.]*/gi;

/**
 * `postgres://user:password@host`, up to the last `@`, since a decoded password can hold one; it can hold a
 * space too, hence the second form.
 */
const URL_CREDENTIALS = /:\/\/(?:\S*|[^\s/@]*:[^/@]*)@/g;
const LABELLED_SECRET =
  /(key|token|secret|password|authorization)(["']?\s*[:=]\s*)(?:(?:bearer|basic|digest|token)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
/** `Bearer x`, `Token x`: a value of any length. */
const SCHEME_AND_SECRET = /(?<![a-z0-9])(bearer|token)\s+(?!\[removed\])[^\s,;]+/gi;
/** An AWS access key id: 20 characters, too short for {@link KEY_LIKE_RUN}. */
const AWS_ACCESS_KEY_ID = /A(?:KIA|SIA)[A-Z0-9]{16}/g;
/** 40 or more characters of base64, `/` and `+` included: an AWS secret access key has exactly 40. */
const BASE64_RUN = /[A-Za-z0-9+/=]{40,}/g;
/** 24 or more characters holding both letters and digits. */
const KEY_LIKE_RUN = /[A-Za-z0-9_-]{24,}/g;

const DECIMAL_DEGREES = String.raw`[-+]?\d{1,3}\.\d{3,}`;
/** `39.12345,-86.12345`, `39.12345 N, 86.12345 W`: two numbers with three or more decimals. */
const COORDINATE_PAIR = new RegExp(
  String.raw`(?<![\d.])${DECIMAL_DEGREES}[?\s]*[ns]?(?:[\s,;/|]+|(?=[-+]))${DECIMAL_DEGREES}(?!\d)(?:[?\s]*[ew](?![a-z0-9]))?`,
  'gi',
);
const LABELLED_COORDINATE =
  /(?<![a-z0-9])(lat|latitude|lon|lng|long|longitude)["']?\s*[:=]\s*["']?[-+]?\d+(?:\.\d+)?/gi;

const SEPARATOR = String.raw`[\s_,.-]+`;
const STREET_SUFFIX =
  '(?:street|str|st|avenue|ave|road|rd|drive|dr|lane|ln|way|court|ct|circle|cir|boulevard|blvd|place|pl|parkway|pkwy|highway|hwy|terrace|ter|trail|trl|pike|square|sq|alley|aly)';
/** Whatever follows a street up to its ZIP code, so that a hyphenated address does not leave the ZIP behind. */
const REST_OF_ADDRESS = String.raw`(?:(?:${SEPARATOR}[a-z]+){0,4}${SEPARATOR}\d{5}(?:-\d{4})?(?!\d))?`;
/**
 * A house number, one to four words and a street suffix, in any case, joined by spaces, `-`, `_` or dots. A
 * word may hold `?`, which stands for a letter that has no ASCII spelling.
 */
const LOOSE_STREET_ADDRESS_SOURCE = String.raw`(?<![a-z0-9])\d{1,6}[a-z]?${SEPARATOR}(?:[a-z0-9'?]+${SEPARATOR}){1,4}${STREET_SUFFIX}(?![a-z0-9])`;
const LOOSE_STREET_ADDRESS = new RegExp(`${LOOSE_STREET_ADDRESS_SOURCE}${REST_OF_ADDRESS}`, 'gi');
/** Indiana's numbered county roads: `7890 n 500 w`. */
const GRID_ADDRESS = new RegExp(
  String.raw`(?<![a-z0-9])\d{1,6}${SEPARATOR}[nsew]${SEPARATOR}\d{1,5}${SEPARATOR}[nsew](?![a-z0-9])${REST_OF_ADDRESS}`,
  'gi',
);
const SCRUBBED_STREET_ADDRESS = new RegExp(
  String.raw`\[redacted-address\]${REST_OF_ADDRESS}`,
  'gi',
);

/*
 * ZIP codes. A bare five-digit number is a count (`12345 rows`) and is printed: only its neighbourhood makes
 * it a ZIP code.
 */
const ZIP_CODE = String.raw`\d{5}(?:-\d{4})?(?![\d-])`;
/** `IN 46999`, `Indiana 46999`; the lower-case word `in` counts only after a comma or inside a slug. */
const STATE_AND_ZIP = new RegExp(
  String.raw`(?<![A-Za-z0-9])(?:IN|I[Nn][Dd][Ii][Aa][Nn][Aa]|(?<=[,_-]\s*)in)[\s_,.-]+${ZIP_CODE}`,
  'g',
);
/** `zip=46999`, `ZIP code: 46999`, `near 46999`. */
const LABELLED_ZIP = new RegExp(
  String.raw`(?<![a-z0-9])((?:zip(?:[\s_-]?code)?|postal(?:[\s_-]?code)?|postcode|address|near)["']?[\s:=_-]+["']?)${ZIP_CODE}`,
  'gi',
);
/** `Nowhere,46999`: no space after the comma, as in a CSV row or a query string. */
const ZIP_AFTER_CITY = new RegExp(String.raw`(?<=[a-z],)${ZIP_CODE}`, 'gi');
/** Nothing we count is written `46999-1234`. */
const ZIP_PLUS_FOUR = /(?<![\w/-])\d{5}-\d{4}(?![\w/-])/g;

function removeIpv6(candidate: string): string {
  const trimmed = candidate.replace(/^:(?!:)|(?<!:):$|\.+$/g, '');
  return isIP(trimmed) === 0 ? candidate : candidate.replace(trimmed, REMOVED_PLACEHOLDER);
}

function removeUrlCredentials(text: string): string {
  return text.replace(URL_CREDENTIALS, `://${REMOVED_PLACEHOLDER}@`);
}

const holdsLettersAndDigits = (run: string): boolean => /[a-z]/i.test(run) && /\d/.test(run);
const holdsBothCases = (run: string): boolean => /[a-z]/.test(run) && /[A-Z]/.test(run);

function redactSecrets(line: string): string {
  return removeUrlCredentials(line)
    .replace(LABELLED_SECRET, (_match, label: string) => `${label}=${REMOVED_PLACEHOLDER}`)
    .replace(SCHEME_AND_SECRET, (_match, scheme: string) => `${scheme} ${REMOVED_PLACEHOLDER}`)
    .replace(AWS_ACCESS_KEY_ID, REMOVED_PLACEHOLDER)
    .replace(BASE64_RUN, (run) =>
      holdsLettersAndDigits(run) || holdsBothCases(run) ? REMOVED_PLACEHOLDER : run,
    )
    .replace(KEY_LIKE_RUN, (run) => (holdsLettersAndDigits(run) ? REMOVED_PLACEHOLDER : run));
}

function redactPlaces(line: string): string {
  return scrubStreetAddresses(
    line
      .replace(EMAIL_ADDRESS, REMOVED_PLACEHOLDER)
      .replace(IPV6_CANDIDATE, removeIpv6)
      .replace(IPV4_LIKE, REMOVED_PLACEHOLDER)
      .replace(COORDINATE_PAIR, REMOVED_PLACEHOLDER)
      .replace(LABELLED_COORDINATE, (_match, label: string) => `${label}=${REMOVED_PLACEHOLDER}`)
      .replace(LOOSE_STREET_ADDRESS, REMOVED_PLACEHOLDER)
      .replace(GRID_ADDRESS, REMOVED_PLACEHOLDER),
  )
    .replace(SCRUBBED_STREET_ADDRESS, REMOVED_PLACEHOLDER)
    .replace(STATE_AND_ZIP, REMOVED_PLACEHOLDER)
    .replace(LABELLED_ZIP, (_match, label: string) => `${label}${REMOVED_PLACEHOLDER}`)
    .replace(ZIP_AFTER_CITY, REMOVED_PLACEHOLDER)
    .replace(ZIP_PLUS_FOUR, REMOVED_PLACEHOLDER);
}

/** A `+` is a space in a query string but part of a base64 secret, so secrets are looked for both ways. */
function redact(line: string): string {
  return redactPlaces(redactSecrets(redactSecrets(line).replaceAll('+', ' ')));
}

function truncate(text: string, maximumLength: number): string {
  return text.length <= maximumLength
    ? text
    : `${text.slice(0, maximumLength - TRUNCATION_MARK.length).trimEnd()}${TRUNCATION_MARK}`;
}

/**
 * Pure. Free text written by our own code (QA results, alert summaries): decoded, flattened to one ASCII
 * line, redacted, truncated. Losing an occasional harmless word is acceptable; leaking is not.
 */
export function toDigestText(raw: string, maximumLength: number): DigestText {
  // Before decoding too: `%20` in a password would otherwise end the credentials at a space.
  const decoded = decodeRepeatedly(removeUrlCredentials(raw.slice(0, MAX_SCANNED_LENGTH)));
  const line = toAsciiLine(decoded).slice(0, MAX_SCANNED_LENGTH);
  return brand(truncate(redact(line).replace(/ {2,}/g, ' ').trim(), maximumLength));
}

/**
 * The units deploy/systemd installs, without the OnFailure template. tools/deploy/digest-vocabulary.test.ts
 * fails when the two lists differ.
 */
export const OUR_UNIT_NAMES = [
  'just-us-digest.service',
  'just-us-digest.timer',
  'just-us-dump.service',
  'just-us-dump.timer',
  'just-us-fold-page-views.service',
  'just-us-fold-page-views.timer',
  'just-us-imds-guard.service',
  'just-us-ingest-federal.service',
  'just-us-ingest-federal.timer',
  'just-us-ingest-indiana-full.service',
  'just-us-ingest-indiana-full.timer',
  'just-us-ingest-indiana.service',
  'just-us-ingest-indiana.timer',
  'just-us-qa.service',
  'just-us-qa.timer',
  'just-us-site-release.service',
  'just-us-site-release.timer',
  'just-us-subscribers.service',
  'just-us-subscribers.timer',
] as const;
/** With the instances of `just-us-unit-failed@.service` that `OnFailure=just-us-unit-failed@%n.service` starts. */
const PRINTABLE_UNIT_NAMES: ReadonlySet<string> = new Set(
  OUR_UNIT_NAMES.flatMap((unit) => [unit, `just-us-unit-failed@${unit}.service`]),
);

/** Pure. A systemd unit name of ours, or the placeholder: any other name is text nobody has checked. */
export function toUnitName(raw: string, maximumLength: number): DigestText {
  return brand(PRINTABLE_UNIT_NAMES.has(raw) ? truncate(raw, maximumLength) : REMOVED_PLACEHOLDER);
}

const ONLY_DIGITS = /^\d+$/;
const STARTS_WITH_DIGIT = /^\d/;
const IS_STREET_SUFFIX = new RegExp(`^${STREET_SUFFIX}$`);
const SPELLS_STREET_ADDRESS = new RegExp(LOOSE_STREET_ADDRESS_SOURCE, 'i');
/** `163.com` is a website; `1.some.words.example` can be an address. */
const MIN_LABELS_WITH_HOUSE_NUMBER = 3;

function couldSpellAnAddress(host: string): boolean {
  const labels = host.split('.');
  return (
    SPELLS_STREET_ADDRESS.test(host) ||
    (labels.length >= MIN_LABELS_WITH_HOUSE_NUMBER &&
      labels.some((label) => ONLY_DIGITS.test(label))) ||
    (STARTS_WITH_DIGIT.test(host) && labels.some((label) => IS_STREET_SUFFIX.test(label)))
  );
}

/**
 * Pure. A visitor-supplied referring host, or null: M2-25's rule for storing it, and no host whose labels
 * could be a house number and a street (`1.some.words.way`), which that rule lets through.
 */
export function toReferrerHost(raw: string, ownHosts: OwnHosts): DigestText | null {
  const host = toStoredReferrerHost(raw, ownHosts);
  return host === '' || couldSpellAnAddress(host) ? null : brand(host);
}

const RUN_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_LISTED_RUNS = 5;

/** One row of `ingest_runs`, without its error text, which quotes the source. */
export interface RunReference {
  readonly id: string;
  readonly source: SourceSystem;
  readonly status: RunStatus;
}

function runLabel({ id, source, status }: RunReference): string {
  if (!RUN_ID.test(id)) {
    throw new TypeError('toRunList: an ingest run id is a UUID');
  }
  return `run ${id} ${source} ${status}`;
}

/** Pure. The first runs by id, source and status. Ids are checked here: {@link toDigestText} takes a UUID for a key. */
export function toRunList(runs: readonly RunReference[]): DigestText {
  const more = runs.length - MAX_LISTED_RUNS;
  return brand(
    [
      ...runs.slice(0, MAX_LISTED_RUNS).map(runLabel),
      ...(more > 0 ? [`and ${more} more`] : []),
    ].join(', '),
  );
}

/** The paths `page_views_daily` can hold. No dot, so no `..`. */
const CANONICAL_PATH = /^\/[a-z0-9/-]*$/;

/** Pure. Whether a path is safe to look up in the release directory. */
export function isCanonicalPath(path: string): boolean {
  return path.length <= MAX_PATH_LENGTH && CANONICAL_PATH.test(path);
}

/** Pure. The path of a page in the current release, or null. */
export function toPublishedPath(
  raw: string,
  publishedPaths: ReadonlySet<string>,
): DigestText | null {
  return isCanonicalPath(raw) && publishedPaths.has(raw) ? brand(raw) : null;
}

const RELEASE_NAME = /^\d{8}T\d{6}Z-[0-9a-f]{7}$/;

/** Pure. A release directory name (`20261228T090011Z-6ab14a7`), or null. */
export function toReleaseName(raw: string): DigestText | null {
  return RELEASE_NAME.test(raw) ? brand(raw) : null;
}
