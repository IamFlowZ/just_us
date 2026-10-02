/**
 * GovInfo package ids and text URLs, derived from Congress.gov `/text` format URLs with zero GovInfo
 * requests. M3 fetches `text_url` with the same key in the `X-Api-Key` header. Pure.
 */

import { SourceDataError } from '../common/errors.js';
import { type BillKey, billSourceId, findBillTypeByApiCode } from './bill-types.js';

/** GovInfo's package endpoint. */
export const GOVINFO_PACKAGES_BASE_URL = 'https://api.govinfo.gov/packages/';

/** A GPO package named by a text format URL. */
export interface GpoPackage {
  /** 'BILLS-119hr1enr' | 'PLAW-119publ21' */
  readonly packageId: string;
  /** 'BILLS' | 'PLAW' | … */
  readonly collection: string;
  /** The GPO bill version code ('ih', 'enr') for BILLS packages; null otherwise. */
  readonly versionCode: string | null;
}

/** A version's text formats, as `/text` returns them. */
export interface TextVersionLike {
  readonly type: string;
  readonly formats: ReadonlyArray<{ readonly type: string; readonly url: string }>;
}

const PACKAGE_FILE_NAME = /^([A-Z]+)-([A-Za-z0-9]+)$/;
/**
 * 'BILLS-119hr6644eas2': congress, type, number, version code. The code is a letter followed by
 * letters and digits: GPO adds digits when a stage repeats or varies (seen live in the 119th during
 * the M1-08 backfill: H.R. 6644 'eas2', H.R. 3426 'rfs2' and 'eh1s'). The number ends at the first
 * letter, so it never takes the code's digits.
 */
const BILLS_PACKAGE_ID = /^BILLS-(\d+)([a-z]+?)(\d+)([a-z][a-z0-9]*)$/;
const FILE_EXTENSION = /\.[a-z]+$/i;
const USLM_SUFFIX = /_uslm$/i;
const NON_SLUG_CHARACTERS = /[^a-z0-9]+/g;
const EDGE_DASHES = /^-+|-+$/g;

/** Known text-format extensions → media type (`bill_versions.links[].media_type`). */
const MEDIA_TYPES_BY_SUFFIX = [
  { suffix: '_uslm.xml', mediaType: 'application/uslm+xml' },
  { suffix: '.htm', mediaType: 'text/html' },
  { suffix: '.html', mediaType: 'text/html' },
  { suffix: '.pdf', mediaType: 'application/pdf' },
  { suffix: '.xml', mediaType: 'application/xml' },
  { suffix: '.txt', mediaType: 'text/plain' },
] as const;
const DEFAULT_MEDIA_TYPE = 'application/octet-stream';

function fileNameOf(url: string): string | undefined {
  try {
    const pathname = new URL(url).pathname;
    return pathname.slice(pathname.lastIndexOf('/') + 1);
  } catch {
    return undefined;
  }
}

/**
 * The package a format URL names: the file name without its extension and '_uslm'.
 * `BILLS-119hr1enr.htm` → { 'BILLS-119hr1enr', 'BILLS', 'enr' }; `PLAW-119publ21.htm` →
 * { 'PLAW-119publ21', 'PLAW', null }; anything else → undefined. A BILLS package must name the
 * bill being mapped, else `SourceDataError` (a text URL for another bill is a source defect).
 */
export function parseGpoPackage(textFormatUrl: string, expected: BillKey): GpoPackage | undefined {
  const fileName = fileNameOf(textFormatUrl);
  if (fileName === undefined) {
    return undefined;
  }
  const packageId = fileName.replace(FILE_EXTENSION, '').replace(USLM_SUFFIX, '');
  const packageMatch = PACKAGE_FILE_NAME.exec(packageId);
  if (packageMatch === null) {
    return undefined;
  }
  const collection = packageMatch[1] ?? '';
  if (collection !== 'BILLS') {
    return { packageId, collection, versionCode: null };
  }
  const billsMatch = BILLS_PACKAGE_ID.exec(packageId);
  const [, congressText = '', typeText = '', numberText = '', versionCode = ''] = billsMatch ?? [];
  const named = findBillTypeByApiCode(typeText);
  const namesExpected =
    billsMatch !== null &&
    Number(congressText) === expected.congress &&
    named?.code === expected.type &&
    Number(numberText) === expected.number;
  if (!namesExpected) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'bill-text',
      key: billSourceId(expected),
      problem: `text format URL names ${packageId}`,
    });
  }
  return { packageId, collection, versionCode };
}

/** 'https://api.govinfo.gov/packages/BILLS-119hr1ih/htm': GPO text in `<pre>`. */
export function govInfoTextUrl(packageId: string): string {
  return `${GOVINFO_PACKAGES_BASE_URL}${packageId}/htm`;
}

/** The media type of a text format URL, by its suffix. */
export function mediaTypeForTextUrl(url: string): string {
  const lower = (fileNameOf(url) ?? url).toLowerCase();
  return (
    MEDIA_TYPES_BY_SUFFIX.find(({ suffix }) => lower.endsWith(suffix))?.mediaType ??
    DEFAULT_MEDIA_TYPE
  );
}

/** The first package any of a version's formats names, or undefined. */
export function packageOfVersion(
  version: TextVersionLike,
  expected: BillKey,
): GpoPackage | undefined {
  const packages = version.formats
    .map((format) => parseGpoPackage(format.url, expected))
    .filter((candidate): candidate is GpoPackage => candidate !== undefined);
  return packages.find((candidate) => candidate.versionCode !== null) ?? packages[0];
}

/**
 * `bill_versions.source_key`: the BILLS version code ('ih', 'enr'), else the package id
 * ('PLAW-119publ21'), else `type:${slug(type)}` for a version with no formats yet.
 */
export function versionSourceKey(version: TextVersionLike, expected: BillKey): string {
  const gpoPackage = packageOfVersion(version, expected);
  if (gpoPackage !== undefined) {
    return gpoPackage.versionCode ?? gpoPackage.packageId;
  }
  const typeSlug = version.type
    .toLowerCase()
    .replace(NON_SLUG_CHARACTERS, '-')
    .replace(EDGE_DASHES, '');
  return `type:${typeSlug}`;
}
