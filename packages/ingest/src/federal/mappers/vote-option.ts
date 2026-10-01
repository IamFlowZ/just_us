/** Vote-cast strings → `vote_option`. Pure. */
import type { VoteOption } from '@just-us/db';

/**
 * Exact source strings (House JSON, Clerk XML, senate.gov). `Guilty`/`Not Guilty` are impeachment
 * trial votes (M1-05). Anything else, e.g. a Speaker-election candidate's name, maps to 'other';
 * `raw_option` keeps it.
 */
export const VOTE_CAST_OPTIONS = {
  Yea: 'yes',
  Aye: 'yes',
  Guilty: 'yes',
  Nay: 'no',
  No: 'no',
  'Not Guilty': 'no',
  Present: 'present',
  'Not Voting': 'not_voting',
} as const satisfies Readonly<Record<string, VoteOption>>;

function isKnownVoteCast(value: string): value is keyof typeof VOTE_CAST_OPTIONS {
  return Object.hasOwn(VOTE_CAST_OPTIONS, value);
}

/** The option for a vote-cast string; unknown values (candidate names) → 'other'. */
export function toVoteOption(voteCast: string): VoteOption {
  return isKnownVoteCast(voteCast) ? VOTE_CAST_OPTIONS[voteCast] : 'other';
}
