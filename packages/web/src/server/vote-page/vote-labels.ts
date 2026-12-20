/**
 * The vote page's vocabularies (M2-08 §5.3–5.5): plain-English names for chambers, vote options,
 * motion kinds and majority requirements. `MOTION_KINDS` lives in `@just-us/ingest`, which the web
 * package must not import (W9), so the stored values are listed here and an unknown one is omitted.
 */
import type { Chamber, GovernmentLevel, VoteOption } from '@just-us/db';
import { WebStoredDataInvalidError } from '../errors.js';

/** The chamber as the Chamber fact and the scope notes name it. */
export const CHAMBER_NAMES = {
  federal: { house: 'U.S. House', senate: 'U.S. Senate' },
  state: { house: 'Indiana House of Representatives', senate: 'Indiana Senate' },
} as const satisfies Record<GovernmentLevel, Record<Chamber, string>>;

/** The chamber in the document title and the Indiana caption, where space is short. */
export const SHORT_CHAMBER_NAMES = {
  federal: { house: 'U.S. House', senate: 'U.S. Senate' },
  state: { house: 'Indiana House', senate: 'Indiana Senate' },
} as const satisfies Record<GovernmentLevel, Record<Chamber, string>>;

/** How a member voted, as the Vote column and the caption say it. `other` prints the raw option instead. */
export const VOTE_OPTION_LABELS = {
  yes: 'Yes',
  no: 'No',
  present: 'Present',
  excused: 'Excused',
  not_voting: 'Did not vote',
} as const satisfies Record<Exclude<VoteOption, 'other'>, string>;

/** The order of the groups in the positions table (§5.5, Q1); `other` options follow, by raw text. */
export const VOTE_OPTION_ORDER = [
  'yes',
  'no',
  'present',
  'excused',
  'not_voting',
  'other',
] as const satisfies readonly VoteOption[];

/** The Kind of vote fact. `other`, null and any value not listed here omit the fact (§5.3). */
export const MOTION_KIND_LABELS = {
  passage: 'Passage',
  amendment: 'Amendment',
  cloture: 'Cloture (a vote to end debate)',
  concurrence: "Agreeing to the other chamber's changes",
  conference_report: 'Conference committee report',
  nomination: 'Nomination',
  procedural: 'Procedural motion',
} as const;

/** The stored majority requirements (F11); any other value is printed verbatim. */
export const MAJORITY_REQUIREMENT_LABELS = {
  '1/2': 'Simple majority (1/2)',
  '2/3': 'Two-thirds (2/3)',
  '3/5': 'Three-fifths (3/5)',
} as const;

function lookUp<Labels extends Readonly<Record<string, string>>>(
  labels: Labels,
  key: string,
): string | undefined {
  return Object.hasOwn(labels, key) ? labels[key as keyof Labels] : undefined;
}

/** 'Cloture (a vote to end debate)'; null for null, empty, 'other' or an unknown kind (the fact is omitted). */
export function labelMotionKind(motionKind: string | null): string | null {
  if (motionKind === null) {
    return null;
  }
  return lookUp(MOTION_KIND_LABELS, motionKind) ?? null;
}

/** 'Two-thirds (2/3)'; an unknown value verbatim; null or blank → null (omitted). */
export function labelMajorityRequirement(majorityRequirement: string | null): string | null {
  if (majorityRequirement === null || majorityRequirement.trim() === '') {
    return null;
  }
  return lookUp(MAJORITY_REQUIREMENT_LABELS, majorityRequirement) ?? majorityRequirement;
}

/**
 * 'Yes' … 'Did not vote'; for `other` the raw option as the source printed it ('Johnson (LA)').
 * `naturalKey` ('openstates in:2026:house:rc:403 ocd-person/…') locates an impossible option.
 */
export function labelVoteOption(option: VoteOption, rawOption: string, naturalKey: string): string {
  switch (option) {
    case 'yes':
    case 'no':
    case 'present':
    case 'excused':
    case 'not_voting':
      return VOTE_OPTION_LABELS[option];
    case 'other':
      return rawOption;
    default: {
      const impossible: never = option;
      // A Postgres enum makes this unreachable unless the schema and VoteOption drift apart.
      throw new WebStoredDataInvalidError(
        { table: 'vote_positions', naturalKey, column: 'option' },
        `unknown vote option ${JSON.stringify(String(impossible))}`,
      );
    }
  }
}
