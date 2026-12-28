/**
 * The only way free text gets into the operator digest (M2-26 §3.4). The logger's redaction hook misses
 * IPs, keys, e-mail addresses, ZIP codes and hyphenated or lower-case addresses, so the digest has its
 * own rules. The result is a branded type: the renderer does not compile with an unchecked string.
 */
import { isIP } from 'node:net';
import { scrubStreetAddresses } from '@just-us/shared';
import { type OwnHosts, toStoredReferrerHost } from '../page-views/referrer-host.js';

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

/** One line of printable ASCII. NFKD also turns full-width digits into digits the patterns can see. */
function toAsciiLine(text: string): string {
  return text
    .replace(/[≤≥≠→×·–—−‑‐’‘“”]/gu, (sign) => ASCII_SPELLINGS[sign] ?? '?')
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .replace(INVISIBLE, '')
    .replace(NON_PRINTING, ' ')
    .replace(NOT_ASCII, '?');
}

const EMAIL_ADDRESS = /[^\s@<>()"',;:=]+@[^\s@<>()"',;:=]+/g;
/** Dotted or dashed: `203.0.113.7`, `203-0-113-7`. */
const IPV4_LIKE = /(?<!\d)\d{1,3}(?:[.-]\d{1,3}){3}(?!\d)/g;
const IPV6_CANDIDATE = /(?<![a-z0-9])[0-9a-f:.]*:[0-9a-f:.]*/gi;
const LABELLED_SECRET =
  /(key|token|secret|password|authorization)(["']?\s*[:=]\s*)(?:(?:bearer|basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
/** 24 or more characters holding both letters and digits. */
const KEY_LIKE_RUN = /[A-Za-z0-9_-]{24,}/g;

const SEPARATOR = String.raw`[\s_,.-]+`;
const STREET_SUFFIX =
  '(?:street|str|st|avenue|ave|road|rd|drive|dr|lane|ln|way|court|ct|circle|cir|boulevard|blvd|place|pl|parkway|pkwy|highway|hwy|terrace|ter|trail|trl|pike|square|sq|alley|aly)';
/** Whatever follows a street up to its ZIP code, so that a hyphenated address does not leave the ZIP behind. */
const REST_OF_ADDRESS = String.raw`(?:(?:${SEPARATOR}[a-z]+){0,4}${SEPARATOR}\d{5}(?:-\d{4})?(?!\d))?`;
/** A house number, one to four words and a street suffix, in any case, joined by spaces, `-` or `_`. */
const LOOSE_STREET_ADDRESS = new RegExp(
  String.raw`(?<![a-z0-9])\d{1,6}[a-z]?${SEPARATOR}(?:[a-z0-9']+${SEPARATOR}){1,4}${STREET_SUFFIX}(?![a-z0-9])${REST_OF_ADDRESS}`,
  'gi',
);
/** Indiana's numbered county roads: `7890 n 500 w`. */
const GRID_ADDRESS = new RegExp(
  String.raw`(?<![a-z0-9])\d{1,6}${SEPARATOR}[nsew]${SEPARATOR}\d{1,5}${SEPARATOR}[nsew](?![a-z0-9])${REST_OF_ADDRESS}`,
  'gi',
);
const STATE_AND_ZIP = /(?<![a-z0-9])in[\s_,.-]+4[67]\d{3}(?:-\d{4})?(?!\d)/gi;
/** A stand-alone five-digit number; not one inside a path, a slug or a comma-grouped number. */
const STANDALONE_ZIP = /(?<![\w/-])(?<!\d\.)\d{5}(?:-\d{4})?(?![\w/-]|,\d{3}|\.\d)/g;

function removeIpv6(candidate: string): string {
  const trimmed = candidate.replace(/^:(?!:)|(?<!:):$|\.+$/g, '');
  return isIP(trimmed) === 0 ? candidate : candidate.replace(trimmed, REMOVED_PLACEHOLDER);
}

function redact(line: string): string {
  return scrubStreetAddresses(
    line
      .replace(EMAIL_ADDRESS, REMOVED_PLACEHOLDER)
      .replace(IPV6_CANDIDATE, removeIpv6)
      .replace(IPV4_LIKE, REMOVED_PLACEHOLDER)
      .replace(LABELLED_SECRET, (_match, label: string) => `${label}=${REMOVED_PLACEHOLDER}`)
      .replace(KEY_LIKE_RUN, (run) =>
        /[a-z]/i.test(run) && /\d/.test(run) ? REMOVED_PLACEHOLDER : run,
      )
      .replace(LOOSE_STREET_ADDRESS, REMOVED_PLACEHOLDER)
      .replace(GRID_ADDRESS, REMOVED_PLACEHOLDER),
  )
    .replaceAll('[redacted-address]', REMOVED_PLACEHOLDER)
    .replace(STATE_AND_ZIP, REMOVED_PLACEHOLDER)
    .replace(STANDALONE_ZIP, REMOVED_PLACEHOLDER);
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
  const line = toAsciiLine(
    decodeRepeatedly(raw.slice(0, MAX_SCANNED_LENGTH)).replaceAll('+', ' '),
  ).slice(0, MAX_SCANNED_LENGTH);
  return brand(truncate(redact(line).replace(/ {2,}/g, ' ').trim(), maximumLength));
}

/** Our unit names hold only letters and dashes, so they cannot spell an address, an IP or a key. */
const OUR_UNIT_NAME =
  /^just-us-[a-z]+(?:-[a-z]+)*(?:@just-us-[a-z]+(?:-[a-z]+)*\.service)?\.(?:service|timer)$/;

/** Pure. A systemd unit name of ours, or the placeholder: any other name is text nobody has checked. */
export function toUnitName(raw: string, maximumLength: number): DigestText {
  return brand(OUR_UNIT_NAME.test(raw) ? truncate(raw, maximumLength) : REMOVED_PLACEHOLDER);
}

/** Pure. A visitor-supplied referring host that M2-25's rule still accepts, or null. */
export function toReferrerHost(raw: string, ownHosts: OwnHosts): DigestText | null {
  const host = toStoredReferrerHost(raw, ownHosts);
  return host === '' ? null : brand(host);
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
