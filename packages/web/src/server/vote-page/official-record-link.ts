/**
 * The vote's official record (M2-08 §5.6, F18): the stored `source_url` is machine XML for federal
 * votes, so it is turned into the human-readable page the same office publishes. Derived from the
 * stored URL only, never guessed from the roll-call number (missing numbers also return 200).
 */
import type { SourceSystem } from '@just-us/db';
import { WebStoredDataInvalidError } from '../errors.js';

export interface OfficialRecordLink {
  readonly href: string;
  /** 'Official roll call from the Clerk of the U.S. House' | … | 'Official record' */
  readonly text: string;
  /** 'Source: Congress.gov' | 'Source: U.S. Senate' | 'Source: Open States, from the Indiana General Assembly' */
  readonly sourceText: string;
}

export const OFFICIAL_RECORD_TEXTS = {
  houseClerk: 'Official roll call from the Clerk of the U.S. House',
  senate: 'Official roll call from the U.S. Senate',
  indianaGeneralAssembly: 'Official roll call (PDF) from the Indiana General Assembly',
  unrecognised: 'Official record',
} as const;

/** Where the stored vote came from, per source system that stores votes. */
export const VOTE_SOURCE_TEXTS = {
  congress_gov: 'Source: Congress.gov',
  senate_gov: 'Source: U.S. Senate',
  openstates: 'Source: Open States, from the Indiana General Assembly',
} as const satisfies Partial<Record<SourceSystem, string>>;

/** https://clerk.house.gov/evs/2026/roll100.xml → year 2026, roll 100. */
const HOUSE_CLERK_XML = /^https:\/\/clerk\.house\.gov\/evs\/(\d{4})\/roll(\d+)\.xml$/;
/** https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.xml */
const SENATE_LIS_XML =
  /^(https:\/\/www\.senate\.gov\/legislative\/LIS\/roll_call_votes\/vote\d+\/vote_\d+_\d+_\d+)\.xml$/;
/** https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.8_H.pdf */
const INDIANA_GENERAL_ASSEMBLY_PDF = /^https:\/\/iga\.in\.gov\/\S+\.pdf$/;

function sourceTextFor(source: SourceSystem, naturalKey: string): string {
  if (Object.hasOwn(VOTE_SOURCE_TEXTS, source)) {
    return VOTE_SOURCE_TEXTS[source as keyof typeof VOTE_SOURCE_TEXTS];
  }
  // Votes are stored only from the sources above (M1-04..06); anything else is data drift.
  throw new WebStoredDataInvalidError(
    { table: 'votes', naturalKey, column: 'source' },
    `no vote source text for source system ${JSON.stringify(source)}`,
  );
}

function isWebUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * The official page for a stored `source_url`; null when there is none (the section is omitted) or
 * when it is not an http(s) URL (never link a stored `javascript:` or relative value).
 */
export function toOfficialRecordLink(
  sourceUrl: string | null,
  source: SourceSystem,
  /** The vote's stored natural key ('senate_gov 119-2-00009'), named if the source is unknown. */
  naturalKey: string,
): OfficialRecordLink | null {
  if (sourceUrl === null || !isWebUrl(sourceUrl)) {
    return null;
  }
  const sourceText = sourceTextFor(source, naturalKey);
  const house = HOUSE_CLERK_XML.exec(sourceUrl);
  if (house !== null) {
    const [, year, paddedRoll] = house;
    return {
      href: `https://clerk.house.gov/Votes/${year}${Number(paddedRoll)}`,
      text: OFFICIAL_RECORD_TEXTS.houseClerk,
      sourceText,
    };
  }
  const senate = SENATE_LIS_XML.exec(sourceUrl);
  if (senate !== null) {
    return { href: `${senate[1]}.htm`, text: OFFICIAL_RECORD_TEXTS.senate, sourceText };
  }
  if (INDIANA_GENERAL_ASSEMBLY_PDF.test(sourceUrl)) {
    return { href: sourceUrl, text: OFFICIAL_RECORD_TEXTS.indianaGeneralAssembly, sourceText };
  }
  return { href: sourceUrl, text: OFFICIAL_RECORD_TEXTS.unrecognised, sourceText };
}
