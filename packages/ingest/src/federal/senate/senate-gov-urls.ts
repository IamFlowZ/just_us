import type { CongressSession } from './support/calendar.js';

/** Every senate.gov URL this card requests starts here. */
export const SENATE_GOV_ORIGIN = 'https://www.senate.gov' as const;
/** Detail file names and votes.source_id pad vote numbers to five digits. */
export const PADDED_VOTE_NUMBER_DIGITS = 5;
/** The largest number five padded digits can hold. */
export const MAX_VOTE_NUMBER = 99_999;
/** senate.gov's daily LIS ↔ bioguide member file. */
export const CVC_MEMBER_DATA_URL =
  `${SENATE_GOV_ORIGIN}/legislative/LIS_MEMBER/cvc_member_data.xml` as const;
/** Where a missing roll-call detail redirects (a 200 text/html page, never parsed). */
export const ROLL_CALL_VOTE_NOT_AVAILABLE_URL =
  `${SENATE_GOV_ORIGIN}/legislative/roll-call-vote-not-available.htm` as const;

/** 244 → '00244'. Throws RangeError unless 1 ≤ n ≤ 99 999 (a programmer error). */
export function formatPaddedVoteNumber(voteNumber: number): string {
  if (!Number.isInteger(voteNumber) || voteNumber < 1 || voteNumber > MAX_VOTE_NUMBER) {
    throw new RangeError(
      `Vote number must be an integer in 1..${MAX_VOTE_NUMBER}, got ${voteNumber}`,
    );
  }
  return String(voteNumber).padStart(PADDED_VOTE_NUMBER_DIGITS, '0');
}

/** …/legislative/LIS/roll_call_lists/vote_menu_119_2.xml */
export function voteMenuUrl(congress: number, session: CongressSession): URL {
  return new URL(
    `/legislative/LIS/roll_call_lists/vote_menu_${congress}_${session}.xml`,
    SENATE_GOV_ORIGIN,
  );
}

/** …/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.xml: the directory is 'vote' + congress + session. */
export function rollCallVoteUrl(
  congress: number,
  session: CongressSession,
  voteNumber: number,
): URL {
  return new URL(
    `/legislative/LIS/roll_call_votes/vote${congress}${session}/vote_${congress}_${session}_${formatPaddedVoteNumber(voteNumber)}.xml`,
    SENATE_GOV_ORIGIN,
  );
}

/** votes.source_id per schema.md: '119-2-00244'. */
export function senateVoteSourceId(
  congress: number,
  session: CongressSession,
  voteNumber: number,
): string {
  return `${congress}-${session}-${formatPaddedVoteNumber(voteNumber)}`;
}

/** The daily member file as a URL. */
export function cvcMemberDataUrl(): URL {
  return new URL(CVC_MEMBER_DATA_URL);
}
