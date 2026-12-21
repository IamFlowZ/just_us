/**
 * One Open States vote event → a `votes` row and its `vote_positions` (design §3.8). Pure: the
 * voter directory and stored resolutions come in through the context.
 */
import type {
  Chamber,
  SourceKeyFields,
  VoteInsert,
  VoteOption,
  VotePositionInsert,
} from '@just-us/db';
import { err, ok, type Result } from '@just-us/shared';
import { firstAcceptedUrl } from '../../common/rejected-url.js';
import { hasExplicitOffset, parseOpenStatesInstant } from '../client/instants.js';
import {
  OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION,
  OPENSTATES_VOTE_OPTION_MAP,
  OPENSTATES_VOTE_RESULT_PASSED,
} from '../constants.js';
import type { OpenStatesActionRecord, OpenStatesVoteRecord } from '../records/bill-record.js';
import {
  isPersonIdRejectedInChamber,
  type PositionResolution,
  type PreviousPositionResolutions,
  resolveVotePositions,
} from '../resolve/resolve-vote-positions.js';
import {
  findEntryByLegislatorId,
  resolveByPersonId,
  type VoterDirectory,
  type VoterDirectoryEntry,
} from '../resolve/voter-directory.js';
import { isIsoDate } from './calendar-dates.js';
import { computeVoteContentSha256 } from './content-hash.js';
import { type BillFailureKind, type MappingIssue, rejectedUrlIssue } from './mapping-issues.js';
import { classifyMotionKind, findRollCallAction, type MotionKindBasis } from './motion-kind.js';
import { normalizeNameKey } from './names.js';
import type { OwnedColumns } from './owned-columns.js';
import { buildVoteKey } from './roll-call.js';

/** The `votes` columns the Indiana ingest owns. */
export type IndianaVoteRow = OwnedColumns<
  VoteInsert,
  | 'level'
  | 'chamber'
  | 'sessionId'
  | 'rollCallNumber'
  | 'votedOn'
  | 'votedAt'
  | 'question'
  | 'motionKind'
  | 'motionClassification'
  | 'result'
  | 'passed'
  | 'yesCount'
  | 'noCount'
  | 'presentCount'
  | 'notVotingCount'
  | 'sourceUrl'
  | 'contentSha256'
  | 'raw'
> &
  SourceKeyFields;

/** The `vote_positions` columns the Indiana ingest owns (`party` stays null: not recorded upstream). */
export type IndianaVotePositionRow = OwnedColumns<
  VotePositionInsert,
  'legislatorId' | 'voterKey' | 'voterName' | 'option' | 'rawOption'
>;

/** A vote row and its positions. */
export interface VoteBundle {
  readonly vote: IndianaVoteRow;
  readonly positions: readonly IndianaVotePositionRow[];
}

/** A printed name that stayed unresolved, with its chamber. */
export interface UnresolvedVoterName {
  readonly name: string;
  readonly chamber: Chamber;
}

/** One position whose upstream person id the chamber rule overrode. Names and slugs only (for the log). */
export interface VoterChamberCorrection {
  readonly voteSourceId: string;
  readonly chamber: Chamber;
  readonly votedOn: string;
  readonly voterName: string;
  /** The upstream id's legislator: slug, else display name. */
  readonly fromLegislator: string;
  /** The member the printed name resolved to (slug, else display name); null = left unresolved. */
  readonly toLegislator: string | null;
}

/** A mapped vote with what the run report needs. */
export interface MappedVote {
  readonly bundle: VoteBundle;
  readonly issues: readonly MappingIssue[];
  /** Voter ids the directory does not know (former members to hydrate). */
  readonly referencedPersonIds: readonly string[];
  readonly unresolvedVoterNames: readonly UnresolvedVoterName[];
  readonly motionKindBasis: MotionKindBasis;
  /** Positions the chamber rule re-attributed or left unresolved (M2-14). */
  readonly chamberCorrections: readonly VoterChamberCorrection[];
}

/** What a vote mapping needs besides the vote. */
export interface VoteMappingContext {
  readonly sessionId: string;
  readonly sessionIdentifier: string;
  readonly billSourceId: string;
  /** The bill's actions: the one citing this roll call can name the motion. */
  readonly actions: readonly OpenStatesActionRecord[];
  readonly directory: VoterDirectory;
  readonly previous: PreviousPositionResolutions;
}

/** Why a vote cannot be mapped (fatal for its bill). */
export interface VoteMappingFailure {
  readonly kind: Extract<
    BillFailureKind,
    'vote-chamber' | 'vote-start-date' | 'conflicting-duplicate-position'
  >;
  readonly message: string;
}

/** The count columns of a vote. */
export interface VoteCountSummary {
  readonly yesCount: number;
  readonly noCount: number;
  readonly presentCount: number;
  readonly notVotingCount: number;
  /** Σ counts[].value. */
  readonly countedTotal: number;
  /** countedTotal equals the number of positions and every count equals its position tally. */
  readonly matchesPositions: boolean;
}

type CountField = 'yesCount' | 'noCount' | 'presentCount' | 'notVotingCount';

/** yes, no, abstain → present, excused + not voting + absent → not_voting (S2). */
const COUNT_FIELD_BY_OPTION: Readonly<Record<string, CountField>> = {
  yes: 'yesCount',
  no: 'noCount',
  abstain: 'presentCount',
  excused: 'notVotingCount',
  'not voting': 'notVotingCount',
  absent: 'notVotingCount',
};
const COUNT_FIELDS: readonly CountField[] = [
  'yesCount',
  'noCount',
  'presentCount',
  'notVotingCount',
];
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

/** Open States option → vote_option; unknown options map to 'other' with `recognized` false. */
export function mapVoteOption(option: string): {
  readonly option: VoteOption;
  readonly recognized: boolean;
} {
  const key = option.trim().toLowerCase();
  if (Object.hasOwn(OPENSTATES_VOTE_OPTION_MAP, key)) {
    return {
      option: OPENSTATES_VOTE_OPTION_MAP[key as keyof typeof OPENSTATES_VOTE_OPTION_MAP],
      recognized: true,
    };
  }
  return { option: 'other', recognized: false };
}

/** The count columns. A field with no count option falls back to the position tally. */
export function summarizeVoteCounts(vote: OpenStatesVoteRecord): VoteCountSummary {
  const fieldOf = (option: string): CountField | undefined =>
    COUNT_FIELD_BY_OPTION[option.trim().toLowerCase()];
  const sumCounts = (field: CountField): number | null => {
    const matching = vote.counts.filter((count) => fieldOf(count.option) === field);
    return matching.length === 0 ? null : matching.reduce((total, count) => total + count.value, 0);
  };
  const tallyPositions = (field: CountField): number =>
    vote.positions.filter((position) => fieldOf(position.option) === field).length;
  const [yesCount, noCount, presentCount, notVotingCount] = COUNT_FIELDS.map(
    (field) => sumCounts(field) ?? tallyPositions(field),
  );
  const countedTotal = vote.counts.reduce((total, count) => total + count.value, 0);
  const everyCountAgrees = vote.counts.every(
    (count) =>
      count.value ===
      vote.positions.filter(
        (position) => position.option.trim().toLowerCase() === count.option.trim().toLowerCase(),
      ).length,
  );
  return {
    yesCount: yesCount ?? 0,
    noCount: noCount ?? 0,
    presentCount: presentCount ?? 0,
    notVotingCount: notVotingCount ?? 0,
    countedTotal,
    matchesPositions: countedTotal === vote.positions.length && everyCountAgrees,
  };
}

/** 'lower' | 'upper' → our chamber; anything else ('executive', unknown, null) → null. */
export function chamberOfOrganization(organizationClassification: string | null): Chamber | null {
  if (
    organizationClassification === null ||
    !Object.hasOwn(OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION, organizationClassification)
  ) {
    return null;
  }
  return OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION[
    organizationClassification as keyof typeof OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION
  ];
}

/** 'voted_at': the start instant when the start date carries a time; null for a bare date. */
function parseVotedAt(startDate: string): Result<Date | null, string> {
  const trimmed = startDate.trim();
  if (trimmed.length === ISO_DATE_LENGTH) {
    return ok(null);
  }
  const instant = parseOpenStatesInstant(trimmed);
  if (!instant.ok || !hasExplicitOffset(trimmed)) {
    return err(`start_date "${startDate}" is not a date-time with an offset`);
  }
  return ok(new Date(instant.value));
}

function labelOf(entry: VoterDirectoryEntry): string {
  return entry.slug ?? entry.displayName;
}

/**
 * The correction record of a position the chamber rule touched, or null for any other resolution.
 * The resolver only yields 'chamber-name' / 'not-seated-in-chamber' for a known person id (and a
 * known target), so a missing id or entry is a programmer error and throws.
 */
export function chamberCorrectionOf(
  directory: VoterDirectory,
  resolution: PositionResolution,
  position: { readonly voterName: string; readonly voterPersonId: string | null },
  vote: { readonly voteSourceId: string; readonly chamber: Chamber; readonly votedOn: string },
): VoterChamberCorrection | null {
  const corrected = resolution.kind === 'resolved' && resolution.method === 'chamber-name';
  const unattributed =
    resolution.kind === 'unresolved' && resolution.reason === 'not-seated-in-chamber';
  if (!corrected && !unattributed) {
    return null;
  }
  const from =
    position.voterPersonId === null ? null : resolveByPersonId(directory, position.voterPersonId);
  if (from === null) {
    throw new Error(
      `mapVoteRecord: ${vote.voteSourceId}: chamber rule applied to "${position.voterName}" without a known upstream person id`,
    );
  }
  let toLegislator: string | null = null;
  if (resolution.kind === 'resolved') {
    const target = findEntryByLegislatorId(directory, resolution.legislatorId);
    if (target === null) {
      throw new Error(
        `mapVoteRecord: ${vote.voteSourceId}: chamber rule target of "${position.voterName}" is not in the directory`,
      );
    }
    toLegislator = labelOf(target);
  }
  return {
    voteSourceId: vote.voteSourceId,
    chamber: vote.chamber,
    votedOn: vote.votedOn,
    voterName: position.voterName,
    fromLegislator: labelOf(from),
    toLegislator,
  };
}

function describeUnresolved(resolution: PositionResolution): string {
  return resolution.kind === 'unresolved' ? resolution.reason : 'resolved';
}

/**
 * Maps one vote: chamber (else 'vote-chamber'), `voted_on` = the start date's legislative date
 * (upstream writes Indianapolis local time with its offset), `voted_at` = the instant, key per
 * `buildVoteKey`, `motion_kind` per `classifyMotionKind`, counts per `summarizeVoteCounts`,
 * positions resolved per `resolveVotePositions` with `voter_key` = the resolved legislator's
 * canonical person id; for an unresolved position the given person id, else `name:<key>`, except a
 * position whose id the chamber rule rejected (`isPersonIdRejectedInChamber`: 'not-seated-in-chamber',
 * or a correction that then collided as 'duplicate-legislator'), which keys `name:<key>` (never on an
 * id we rejected). Two positions with one voter key and one option → one is dropped; with
 * different options → 'conflicting-duplicate-position'.
 */
export function mapVoteRecord(
  vote: OpenStatesVoteRecord,
  context: VoteMappingContext,
): Result<MappedVote, VoteMappingFailure> {
  const chamber = chamberOfOrganization(vote.organizationClassification);
  if (chamber === null) {
    return err({
      kind: 'vote-chamber',
      message: `vote organization "${vote.organizationClassification}" is not a chamber`,
    });
  }
  const votedOn = vote.startDate.trim().slice(0, ISO_DATE_LENGTH);
  const votedAt = parseVotedAt(vote.startDate);
  if (!isIsoDate(votedOn) || !votedAt.ok) {
    return err({
      kind: 'vote-start-date',
      message: `vote start_date "${vote.startDate}" is not usable`,
    });
  }
  const issues: MappingIssue[] = [];
  const key = buildVoteKey({
    sessionIdentifier: context.sessionIdentifier,
    chamber,
    billSourceId: context.billSourceId,
    startDate: vote.startDate,
    motionText: vote.motionText,
    sources: vote.sources,
  });
  if (key.kind === 'content-hash') {
    issues.push({ kind: 'vote-key-fallback', detail: `${context.billSourceId}: ${key.sourceId}` });
  }
  const rollCallAction =
    key.rollCall === null
      ? null
      : findRollCallAction(context.actions, { number: key.rollCall.number, chamber, votedOn });
  const motion = classifyMotionKind({
    motionText: vote.motionText,
    rollCallActionDescription: rollCallAction?.description ?? null,
  });
  if (motion.kind === 'other') {
    issues.push({ kind: 'motion-kind-other', detail: vote.motionText });
  }
  const passedKey = vote.result.trim().toLowerCase();
  const passed = Object.hasOwn(OPENSTATES_VOTE_RESULT_PASSED, passedKey)
    ? OPENSTATES_VOTE_RESULT_PASSED[passedKey as keyof typeof OPENSTATES_VOTE_RESULT_PASSED]
    : null;
  if (passed === null) {
    issues.push({ kind: 'unknown-vote-result', detail: `${key.sourceId}: ${vote.result}` });
  }
  const counts = summarizeVoteCounts(vote);
  if (!counts.matchesPositions) {
    issues.push({
      kind: 'vote-count-mismatch',
      detail: `${key.sourceId}: counts ${counts.countedTotal}, positions ${vote.positions.length}`,
    });
  }
  const resolutions = resolveVotePositions(
    context.directory,
    {
      voteSourceId: key.sourceId,
      chamber,
      votedOn,
      countedTotal: counts.countedTotal,
      positions: vote.positions,
    },
    context.previous,
  );

  const positionsByKey = new Map<string, IndianaVotePositionRow>();
  const referencedPersonIds = new Set<string>();
  const unresolvedVoterNames: UnresolvedVoterName[] = [];
  const chamberCorrections: VoterChamberCorrection[] = [];
  for (const [index, position] of vote.positions.entries()) {
    const resolution = resolutions[index] ?? { kind: 'unresolved', reason: 'no-match' };
    const option = mapVoteOption(position.option);
    if (!option.recognized) {
      issues.push({ kind: 'unknown-vote-option', detail: `${key.sourceId}: ${position.option}` });
    }
    if (resolution.kind === 'unresolved') {
      issues.push({
        kind: 'unresolved-voter',
        detail: `${key.sourceId}: ${position.voterName} (${describeUnresolved(resolution)})`,
      });
      unresolvedVoterNames.push({ name: position.voterName, chamber });
      if (resolution.reason === 'unknown-person-id' && position.voterPersonId !== null) {
        referencedPersonIds.add(position.voterPersonId);
      }
    }
    const correction = chamberCorrectionOf(context.directory, resolution, position, {
      voteSourceId: key.sourceId,
      chamber,
      votedOn,
    });
    if (correction !== null) {
      chamberCorrections.push(correction);
    }
    const nameKey = `name:${normalizeNameKey(position.voterName)}`;
    // A rejected upstream id never becomes a key, whatever the final reason (a corrected position
    // that then collides ends 'duplicate-legislator' but its id was still rejected).
    const voterKey =
      resolution.kind === 'resolved'
        ? resolution.personId
        : resolution.reason === 'not-seated-in-chamber' ||
            isPersonIdRejectedInChamber(context.directory, position, chamber, votedOn)
          ? nameKey
          : (position.voterPersonId ?? nameKey);
    const row: IndianaVotePositionRow = {
      legislatorId: resolution.kind === 'resolved' ? resolution.legislatorId : null,
      voterKey,
      voterName: position.voterName,
      option: option.option,
      rawOption: position.option,
    };
    const existing = positionsByKey.get(voterKey);
    if (existing === undefined) {
      positionsByKey.set(voterKey, row);
    } else if (existing.option === row.option) {
      issues.push({ kind: 'duplicate-position-dropped', detail: `${key.sourceId}: ${voterKey}` });
    } else {
      return err({
        kind: 'conflicting-duplicate-position',
        message: `${key.sourceId}: voter ${voterKey} is recorded as both ${existing.option} and ${row.option}`,
      });
    }
  }

  const sourceUrl = firstAcceptedUrl('vote.source_url', [
    key.rollCall?.pdfUrl,
    vote.sources[0]?.url,
  ]);
  issues.push(...sourceUrl.rejected.map(rejectedUrlIssue));
  return ok({
    bundle: {
      vote: {
        level: 'state',
        chamber,
        source: 'openstates',
        sourceId: key.sourceId,
        sessionId: context.sessionId,
        rollCallNumber: key.rollCall?.number ?? null,
        votedOn,
        votedAt: votedAt.value,
        question: vote.motionText,
        motionKind: motion.kind,
        motionClassification: [...vote.motionClassification],
        result: vote.result,
        passed,
        yesCount: counts.yesCount,
        noCount: counts.noCount,
        presentCount: counts.presentCount,
        notVotingCount: counts.notVotingCount,
        sourceUrl: sourceUrl.url,
        contentSha256: computeVoteContentSha256(vote, context.billSourceId),
        raw: vote.raw,
      },
      positions: [...positionsByKey.values()],
    },
    issues,
    referencedPersonIds: [...referencedPersonIds],
    unresolvedVoterNames,
    motionKindBasis: motion.basis,
    chamberCorrections,
  });
}
