/**
 * M2-17: the run-level grouping of M2-14's chamber-rule corrections. The bills step folds each
 * loaded bill's corrections into one immutable map and writes one warn line per (printed name,
 * from, to) group, once per run, with a count and the first vote key seen. Pure except the flush.
 */
import type { Logger } from '@just-us/shared';
import { VOTER_CHAMBER_CORRECTED_LOG_MESSAGE } from '../constants.js';
import type { VoterChamberCorrection } from '../map/map-vote.js';

/** One (printed name, from, to) group of a run. */
export interface ChamberCorrectionGroup {
  readonly voterName: string;
  readonly fromLegislator: string;
  readonly toLegislator: string | null;
  readonly count: number;
  /** The first correction's vote key seen in the run. */
  readonly exampleVoteKey: string;
}

/** Keyed by JSON.stringify([voterName, fromLegislator, toLegislator]). */
export type ChamberCorrectionGroups = ReadonlyMap<string, ChamberCorrectionGroup>;

/** The empty accumulator a run starts with. */
export const NO_CHAMBER_CORRECTION_GROUPS: ChamberCorrectionGroups = new Map();

function groupKeyOf(correction: VoterChamberCorrection): string {
  return JSON.stringify([correction.voterName, correction.fromLegislator, correction.toLegislator]);
}

/** Pure: a new map with `corrections` folded in (count += 1; the example is kept from the first). */
export function addChamberCorrections(
  groups: ChamberCorrectionGroups,
  corrections: readonly VoterChamberCorrection[],
): ChamberCorrectionGroups {
  if (corrections.length === 0) {
    return groups;
  }
  const next = new Map(groups);
  for (const correction of corrections) {
    const key = groupKeyOf(correction);
    const existing = next.get(key);
    next.set(
      key,
      existing === undefined
        ? {
            voterName: correction.voterName,
            fromLegislator: correction.fromLegislator,
            toLegislator: correction.toLegislator,
            count: 1,
            exampleVoteKey: correction.voteSourceId,
          }
        : { ...existing, count: existing.count + 1 },
    );
  }
  return next;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/** Null sorts after every slug or name. */
function compareNullableLast(left: string | null, right: string | null): number {
  if (left === right) {
    return 0;
  }
  if (left === null) {
    return 1;
  }
  return right === null ? -1 : compareCodeUnits(left, right);
}

/** Pure: groups sorted by voterName, fromLegislator, toLegislator (null last), by code unit. */
export function listChamberCorrectionGroups(
  groups: ChamberCorrectionGroups,
): readonly ChamberCorrectionGroup[] {
  return [...groups.values()].toSorted(
    (left, right) =>
      compareCodeUnits(left.voterName, right.voterName) ||
      compareCodeUnits(left.fromLegislator, right.fromLegislator) ||
      compareNullableLast(left.toLegislator, right.toLegislator),
  );
}

/**
 * One warn line per group: `{ voterName, fromLegislator, toLegislator, count, exampleVoteKey }`, with
 * {@link VOTER_CHAMBER_CORRECTED_LOG_MESSAGE}. Slugs, printed names and vote keys only (no internal ids).
 */
export function flushChamberCorrectionLog(logger: Logger, groups: ChamberCorrectionGroups): void {
  for (const group of listChamberCorrectionGroups(groups)) {
    logger.warn(
      {
        voterName: group.voterName,
        fromLegislator: group.fromLegislator,
        toLegislator: group.toLegislator,
        count: group.count,
        exampleVoteKey: group.exampleVoteKey,
      },
      VOTER_CHAMBER_CORRECTED_LOG_MESSAGE,
    );
  }
}
