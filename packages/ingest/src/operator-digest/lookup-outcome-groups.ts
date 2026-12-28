/**
 * What each lookup outcome means to the operator (M2-26 §3.3). The words are packages/web's
 * LOOKUP_OUTCOME_KINDS, repeated because ingest must not depend on web;
 * tools/deploy/digest-vocabulary.test.ts fails when the two lists differ.
 */

/** Ways a submitted address form can end. */
export const LOOKUP_ATTEMPT_GROUPS = ['matched', 'noMatch', 'failed', 'turnedAway'] as const;
/** One of {@link LOOKUP_ATTEMPT_GROUPS}. */
export type LookupAttemptGroup = (typeof LOOKUP_ATTEMPT_GROUPS)[number];
/** An attempt group, or a request that was not a submitted form (mostly crawlers). */
export type LookupOutcomeGroup = LookupAttemptGroup | 'notAnAttempt';

/**
 * matched: the visitor saw legislators. noMatch: the service worked, the address did not lead to
 * Indiana legislators. failed: our side or the Census Bureau's did not work (the number to act on).
 * turnedAway: the request ended before an answer.
 */
export const LOOKUP_OUTCOME_GROUPS = {
  resolved: 'matched',
  'no-match': 'noMatch',
  ambiguous: 'noMatch',
  'outside-indiana': 'noMatch',
  'invalid-address': 'noMatch',
  'layer-missing': 'failed',
  'placeholder-district': 'failed',
  'census-unavailable': 'failed',
  'census-contract-violation': 'failed',
  'district-reference': 'failed',
  failed: 'failed',
  'rate-limited': 'turnedAway',
  busy: 'turnedAway',
  'client-gone': 'turnedAway',
  'malformed-form': 'notAnAttempt',
  'body-too-large': 'notAnAttempt',
  'unsupported-content-type': 'notAnAttempt',
  'method-redirect': 'notAnAttempt',
  'method-not-allowed': 'notAnAttempt',
  'query-rejected': 'notAnAttempt',
} as const satisfies Readonly<Record<string, LookupOutcomeGroup>>;
/** An outcome word this build knows. */
export type LookupOutcomeWord = keyof typeof LOOKUP_OUTCOME_GROUPS;

/** Narrows a word read from the journal. */
export function isLookupOutcomeWord(word: string): word is LookupOutcomeWord {
  return Object.hasOwn(LOOKUP_OUTCOME_GROUPS, word);
}
