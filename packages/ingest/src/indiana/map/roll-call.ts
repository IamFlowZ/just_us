/**
 * The natural key of an Indiana vote event (design §3.8, AC 3). Open States regenerates vote ids
 * whenever `motion_text` or `start_date` changes; IGA's per-chamber roll-call number, encoded in
 * the roll-call PDF's file name, does not.
 */
import { createHash } from 'node:crypto';
import type { Chamber } from '@just-us/db';
import { parseOpenStatesInstant } from '../client/instants.js';
import type { OpenStatesLinkRecord } from '../records/bill-record.js';

/** A roll call as IGA numbers it: per chamber, per session. */
export interface RollCallReference {
  readonly number: number;
  readonly chamber: Chamber;
  readonly pdfUrl: string;
}

/** The key a vote event is stored under. */
export interface VoteKey {
  /** `votes.source_id`. */
  readonly sourceId: string;
  /** → `votes.roll_call_number`. */
  readonly rollCall: RollCallReference | null;
  readonly kind: 'roll-call' | 'content-hash';
}

const ROLL_CALL_PDF_BASENAME_PATTERN = /^[A-Z]+\d+\.(\d+)_([HS])\.pdf$/i;
const CHAMBER_BY_ROLL_CALL_LETTER = { H: 'house', S: 'senate' } as const satisfies Readonly<
  Record<string, Chamber>
>;
const VOTE_KEY_HASH_LENGTH = 16;
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;
const WHITESPACE_RUNS = /\s+/g;

/** Basename 'HB1065.231_S.pdf' → { 231, 'senate' }; 'HB1032.28_H.pdf' → { 28, 'house' }; else null. */
export function parseRollCallPdfUrl(url: string): RollCallReference | null {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = ROLL_CALL_PDF_BASENAME_PATTERN.exec(pathname.split('/').at(-1) ?? '');
  const [, numberText, letter] = match ?? [];
  if (numberText === undefined || letter === undefined) {
    return null;
  }
  const chamber =
    letter.toUpperCase() === 'H' ? CHAMBER_BY_ROLL_CALL_LETTER.H : CHAMBER_BY_ROLL_CALL_LETTER.S;
  return { number: Number(numberText), chamber, pdfUrl: url };
}

/** The UTC instant of a vote's start, or its bare date when it has no time. */
export function voteStartKey(startDate: string): string {
  const instant = parseOpenStatesInstant(startDate);
  return instant.ok ? instant.value : startDate.trim().slice(0, ISO_DATE_LENGTH);
}

/** Motion text lower-cased with whitespace collapsed. */
export function motionKey(motionText: string): string {
  return motionText.toLowerCase().replace(WHITESPACE_RUNS, ' ').trim();
}

/**
 * The natural key, independent of every upstream UUID:
 *   roll call:     `in:${session}:${chamber}:rc:${n}`                                 in:2026:senate:rc:231
 *   content hash:  `in:${session}:${chamber}:h:${sha256(billSourceId ⏎ startInstant ⏎ motionKey)[0..16)}`
 * The roll-call form is used when a source URL parses and its H/S letter agrees with the vote's
 * chamber; otherwise the hash form.
 */
export function buildVoteKey(input: {
  readonly sessionIdentifier: string;
  readonly chamber: Chamber;
  readonly billSourceId: string;
  readonly startDate: string;
  readonly motionText: string;
  readonly sources: readonly OpenStatesLinkRecord[];
}): VoteKey {
  const prefix = `in:${input.sessionIdentifier}:${input.chamber}`;
  const rollCall =
    input.sources
      .map((source) => parseRollCallPdfUrl(source.url))
      .find((reference) => reference !== null && reference.chamber === input.chamber) ?? null;
  if (rollCall !== null) {
    return { sourceId: `${prefix}:rc:${rollCall.number}`, rollCall, kind: 'roll-call' };
  }
  const digest = createHash('sha256')
    .update(
      [input.billSourceId, voteStartKey(input.startDate), motionKey(input.motionText)].join('\n'),
    )
    .digest('hex')
    .slice(0, VOTE_KEY_HASH_LENGTH);
  return { sourceId: `${prefix}:h:${digest}`, rollCall: null, kind: 'content-hash' };
}
