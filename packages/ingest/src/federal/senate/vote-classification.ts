import type { MotionKind } from '../../common/motion-kind.js';

/** Ordered: the first match on the flattened short <question> wins; no match → 'other'. */
export const SENATE_MOTION_KIND_RULES = [
  // 'On the Cloture Motion', 'On Cloture on the Motion to Proceed'
  { pattern: /cloture/i, kind: 'cloture' },
  { pattern: /^On the Nomination\b/, kind: 'nomination' },
  { pattern: /^On the Amendment\b/, kind: 'amendment' },
  // 'On the Motion to Concur in the House Amendment …'. The verb forms only: the design's
  // /\bConcur/ also matched 'On the Concurrent Resolution', which must stay 'passage' (vote 244).
  { pattern: /\bConcur(?:ring|rence)?\b/, kind: 'concurrence' },
  {
    pattern:
      /^On (?:Passage of the Bill|the Joint Resolution|the Concurrent Resolution|the Resolution|the Conference Report|Overriding the Veto)\b/,
    kind: 'passage',
  },
  // to Proceed / Table / Discharge / Recommit / Waive …
  { pattern: /^On the (?:Motion|Point of Order|Decision of the Chair)\b/, kind: 'procedural' },
] as const satisfies ReadonlyArray<{ readonly pattern: RegExp; readonly kind: MotionKind }>;

/** votes.motion_kind from the flattened short question; 'Guilty or Not Guilty' → 'other'. */
export function classifySenateMotionKind(question: string): MotionKind {
  return SENATE_MOTION_KIND_RULES.find((rule) => rule.pattern.test(question))?.kind ?? 'other';
}

/**
 * vote_result phrases that mean the question failed. Checked first, because they contain words
 * of the pass list ('Not Well Taken', 'Not Guilty', 'Veto Sustained').
 */
export const SENATE_FAILED_OUTCOME_SUFFIXES = [
  'Rejected',
  'Not Well Taken',
  'Not Sustained',
  'Not Guilty',
  'Veto Sustained',
  'Defeated',
  'Failed',
] as const;

/** vote_result phrases that mean the question carried. */
export const SENATE_PASSED_OUTCOME_SUFFIXES = [
  'Agreed to',
  'Confirmed',
  'Passed',
  'Well Taken',
  'Overridden',
  'Sustained',
  'Guilty',
] as const;

function endsWithPhrase(text: string, phrase: string): boolean {
  return text.toLowerCase().endsWith(phrase.toLowerCase());
}

/**
 * vote_result → votes.passed. Tallies are never used: 119-2-00073 is 'Cloture Motion Rejected' at
 * 53-47 (3/5 required) and 119-2-00009 is 50-50 decided by the Vice President. An unknown phrase
 * → null (the caller warns; `result` keeps the wording). Case-insensitive.
 */
export function classifySenateVoteOutcome(voteResult: string): boolean | null {
  const trimmed = voteResult.trim();
  if (SENATE_FAILED_OUTCOME_SUFFIXES.some((phrase) => endsWithPhrase(trimmed, phrase))) {
    return false;
  }
  if (SENATE_PASSED_OUTCOME_SUFFIXES.some((phrase) => endsWithPhrase(trimmed, phrase))) {
    return true;
  }
  return null;
}
