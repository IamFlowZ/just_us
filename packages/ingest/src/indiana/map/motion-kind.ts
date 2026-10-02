/**
 * `votes.motion_kind` for Indiana, on the cross-source vocabulary (Dakota, gate 1: map now; third
 * reading → passage, second-reading roll calls → amendment, plus concurrence and conference
 * report; the raw text stays in `question`). Indiana's `motion_classification` is always
 * ['passage'], so the kind is parsed from text.
 *
 * Real 2026 data (all 689 votes of the bulk export): 397 motions end '3rd Reading' (all
 * 'Third reading: passed/defeated'), 129 end '2nd Reading' (all 'Amendment #N … prevailed/failed'),
 * and 161 print only the bill and sponsor ('HB 1001 - Mishler'). For those the bill action that
 * cites the same roll call says what the vote was ('House concurred with Senate amendments; Roll
 * Call 312: …', 'Conference Committee Report 1: adopted by the Senate; Roll Call 283: …'), so it
 * is read when the motion text names no stage.
 */
import type { Chamber } from '@just-us/db';
import type { MotionKind } from '../../common/motion-kind.js';
import type { OpenStatesActionRecord } from '../records/bill-record.js';

/** The subset of the cross-source vocabulary (`common/motion-kind.ts`) Indiana votes map onto. */
export const INDIANA_MOTION_KINDS = [
  'passage',
  'amendment',
  'concurrence',
  'conference_report',
  'other',
] as const satisfies readonly MotionKind[];
/** One of {@link INDIANA_MOTION_KINDS}. */
export type IndianaMotionKind = (typeof INDIANA_MOTION_KINDS)[number];

/** One pattern of a first-match-wins table. */
interface MotionKindPattern {
  readonly kind: Exclude<IndianaMotionKind, 'other'>;
  readonly pattern: RegExp;
}

/**
 * Over the motion text. First match wins: conference report before concurrence (a CCR motion can
 * mention concurring), readings before 'amend' ('2nd Reading' is the amendment stage).
 */
export const MOTION_KIND_PATTERNS = [
  { kind: 'conference_report', pattern: /\bconference\s+committee\s+report\b|\bccr\b/i },
  { kind: 'concurrence', pattern: /\bconcur(?:s|red|rence)?\b/i },
  { kind: 'passage', pattern: /\b(?:3rd|third)\s+reading\b/i },
  { kind: 'amendment', pattern: /\b(?:2nd|second)\s+reading\b/i },
  { kind: 'amendment', pattern: /\bamend(?:ment|ments|ed)?\b/i },
] as const satisfies readonly MotionKindPattern[];

/**
 * Over the text of the bill action that records the same roll call. Only unambiguous stages:
 * 'House concurred with Senate amendments' mentions amendments but is a concurrence, and a
 * resolution's 'Second reading: adopted' is neither an amendment nor, here, a guess.
 */
export const ROLL_CALL_ACTION_MOTION_KIND_PATTERNS = [
  { kind: 'conference_report', pattern: /\bconference\s+committee\s+report\b/i },
  { kind: 'concurrence', pattern: /\bconcurr?(?:s|ed|ence)?\b/i },
  { kind: 'passage', pattern: /\bthird\s+reading\b/i },
  { kind: 'amendment', pattern: /\bamendment\s+#?\d+/i },
] as const satisfies readonly MotionKindPattern[];

function firstMatch(text: string, patterns: readonly MotionKindPattern[]): IndianaMotionKind {
  return patterns.find(({ pattern }) => pattern.test(text))?.kind ?? 'other';
}

/** The motion text alone: 'HB 1065 - Niemeyer - 3rd Reading' → 'passage'; no match → 'other'. */
export function parseMotionKind(motionText: string): IndianaMotionKind {
  return firstMatch(motionText, MOTION_KIND_PATTERNS);
}

/** Where a vote's motion kind came from. */
export type MotionKindBasis = 'motion-text' | 'roll-call-action' | 'none';

/** A motion kind and its basis. */
export interface MotionKindClassification {
  readonly kind: IndianaMotionKind;
  readonly basis: MotionKindBasis;
}

/**
 * The motion text first; when it names no stage, the roll-call action's text; else 'other'.
 */
export function classifyMotionKind(input: {
  readonly motionText: string;
  readonly rollCallActionDescription: string | null;
}): MotionKindClassification {
  const fromMotion = parseMotionKind(input.motionText);
  if (fromMotion !== 'other') {
    return { kind: fromMotion, basis: 'motion-text' };
  }
  if (input.rollCallActionDescription !== null) {
    const fromAction = firstMatch(
      input.rollCallActionDescription,
      ROLL_CALL_ACTION_MOTION_KIND_PATTERNS,
    );
    if (fromAction !== 'other') {
      return { kind: fromAction, basis: 'roll-call-action' };
    }
  }
  return { kind: 'other', basis: 'none' };
}

const ROLL_CALL_CITATION_PATTERN = /\bRoll Call (\d+)\b/gi;
const ACTION_CHAMBER_BY_ORG_CLASSIFICATION: Readonly<Record<string, Chamber>> = {
  lower: 'house',
  upper: 'senate',
};

/**
 * The action that records a roll call: same legislative date, same chamber, and a description
 * citing 'Roll Call {number}'. Roll-call numbers restart per chamber, hence the chamber check.
 * Null when there is no such action or more than one.
 */
export function findRollCallAction(
  actions: readonly OpenStatesActionRecord[],
  rollCall: { readonly number: number; readonly chamber: Chamber; readonly votedOn: string },
): OpenStatesActionRecord | null {
  const matches = actions.filter((action) => {
    if (action.date.slice(0, rollCall.votedOn.length) !== rollCall.votedOn) {
      return false;
    }
    const chamber =
      action.organizationClassification === null
        ? undefined
        : ACTION_CHAMBER_BY_ORG_CLASSIFICATION[action.organizationClassification];
    if (chamber !== rollCall.chamber) {
      return false;
    }
    return [...action.description.matchAll(ROLL_CALL_CITATION_PATTERN)].some(
      ([, cited]) => Number(cited) === rollCall.number,
    );
  });
  const [only] = matches;
  return matches.length === 1 && only !== undefined ? only : null;
}
