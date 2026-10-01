// TODO(M1-08): consolidate with common/ (M1-04's VOTE_CAST_OPTIONS; the Guilty / Not Guilty
// entries are M1-05 request C2.2).
import type { VoteOption } from '@just-us/db';

/**
 * Exact source strings → vote_option. `Guilty` / `Not Guilty` are Senate impeachment-trial votes
 * (vote_116_2_00033.xml); senate.gov counts them in `yeas` / `nays`. Anything else maps to 'other'.
 */
export const VOTE_CAST_OPTIONS = {
  Yea: 'yes',
  Aye: 'yes',
  Nay: 'no',
  No: 'no',
  Present: 'present',
  'Not Voting': 'not_voting',
  Guilty: 'yes',
  'Not Guilty': 'no',
} as const satisfies Readonly<Record<string, VoteOption>>;

function isKnownVoteCast(value: string): value is keyof typeof VOTE_CAST_OPTIONS {
  return Object.hasOwn(VOTE_CAST_OPTIONS, value);
}

/** The vote_option for a source `vote_cast`; unknown text → 'other' (raw_option keeps it). */
export function toVoteOption(voteCast: string): VoteOption {
  return isKnownVoteCast(voteCast) ? VOTE_CAST_OPTIONS[voteCast] : 'other';
}
