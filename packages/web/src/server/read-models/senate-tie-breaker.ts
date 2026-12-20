/**
 * The Senate tie-break, read from `votes.raw->'roll_call_vote'->'tie_breaker'` (M2-08 Q3). Recorded
 * shape (M7): an object on every senate_gov vote, `{ by_whom: '', tie_breaker_vote: '' }` when there
 * was no tie, and `'Yea'` by the Vice President on every tie-break so far.
 */
import type { SourceSystem } from '@just-us/db';
import { z } from 'zod';
import { type StoredValueLocation, WebStoredDataInvalidError } from '../errors.js';
import { parseStoredJson } from './stored-json.js';
import { TIE_BREAKER_OPTIONS, type VoteTieBreaker } from './vote-page-view.js';

export const RAW_TIE_BREAKER_COLUMN = "raw->'roll_call_vote'->'tie_breaker'";

export const senateTieBreakerSchema = z.object({
  by_whom: z.string(),
  tie_breaker_vote: z.string(),
});

/** senate.gov's option words for a tie-break vote. */
const TIE_BREAKER_VOTE_WORDS = {
  Yea: TIE_BREAKER_OPTIONS.yes,
  Nay: TIE_BREAKER_OPTIONS.no,
} as const;

function isTieBreakerVoteWord(word: string): word is keyof typeof TIE_BREAKER_VOTE_WORDS {
  return Object.hasOwn(TIE_BREAKER_VOTE_WORDS, word);
}

/**
 * The tie-break of a vote, or null. Non-Senate sources have none (the raw value is ignored). On a
 * senate_gov vote the object must be present: both fields empty → null; 'Yea' → yes, 'Nay' → no
 * with a named tie-breaker; anything else throws WebStoredDataInvalidError.
 */
export function parseSenateTieBreaker(
  source: SourceSystem,
  rawTieBreaker: unknown,
  naturalKey: string,
): VoteTieBreaker | null {
  if (source !== 'senate_gov') {
    return null;
  }
  const location: StoredValueLocation = {
    table: 'votes',
    naturalKey,
    column: RAW_TIE_BREAKER_COLUMN,
  };
  const tieBreaker = parseStoredJson(senateTieBreakerSchema, rawTieBreaker, location);
  if (tieBreaker.by_whom === '' && tieBreaker.tie_breaker_vote === '') {
    return null;
  }
  if (!isTieBreakerVoteWord(tieBreaker.tie_breaker_vote)) {
    throw new WebStoredDataInvalidError(
      location,
      `tie_breaker_vote ${JSON.stringify(tieBreaker.tie_breaker_vote)} is not Yea, Nay or empty`,
    );
  }
  if (tieBreaker.by_whom === '') {
    throw new WebStoredDataInvalidError(
      location,
      'a tie-break vote names no tie-breaker (by_whom)',
    );
  }
  return {
    byWhom: tieBreaker.by_whom,
    option: TIE_BREAKER_VOTE_WORDS[tieBreaker.tie_breaker_vote],
  };
}
