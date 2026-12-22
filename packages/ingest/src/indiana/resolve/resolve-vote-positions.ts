/**
 * Resolution of vote positions and sponsors to legislators (design §3.9). Fails closed everywhere:
 * an anomaly leaves a position unresolved (kept with `legislator_id` null and counted), never
 * attributed to the wrong person.
 */
import type { Chamber } from '@just-us/db';
import { PRESIDING_OFFICER_NAME_KEYS } from '../constants.js';
import { normalizeNameKey } from '../map/names.js';
import type { OpenStatesSponsorshipRecord } from '../records/bill-record.js';
import {
  findEntryByLegislatorId,
  heldSeatOn,
  heldSeatOnWithOpenFirstTerm,
  type NameMatchTier,
  resolveByPersonId,
  resolveName,
  type VoterDirectory,
  type VoterDirectoryEntry,
} from './voter-directory.js';

/** Stored resolutions that survive roster changes (step 4, "previous"). */
export interface PreviousPositionResolutions {
  /** vote source_id → normalizeNameKey(voter_name) → stored resolution (live positions with a legislator). */
  readonly byVote: ReadonlyMap<
    string,
    ReadonlyMap<string, { readonly legislatorId: string; readonly personId: string }>
  >;
}

/** No stored resolutions. */
export const NO_PREVIOUS_RESOLUTIONS: PreviousPositionResolutions = { byVote: new Map() };

/** How a position was attributed. */
export const POSITION_RESOLUTION_METHODS = [
  'person-id',
  'alias',
  'generated',
  'family-name',
  'presiding-officer',
  'previous',
  /** The upstream id's legislator was not seated in the vote's chamber that day; the printed name named a member who was. */
  'chamber-name',
] as const;
/** One of {@link POSITION_RESOLUTION_METHODS}. */
export type PositionResolutionMethod = (typeof POSITION_RESOLUTION_METHODS)[number];

/** Why a position stays unresolved. */
export const POSITION_UNRESOLVED_REASONS = [
  'unknown-person-id',
  'no-match',
  'ambiguous',
  'presiding-officer-undetermined',
  'duplicate-legislator',
  /** The upstream id's legislator was not seated in the vote's chamber that day, and the printed name named no seated member uniquely. */
  'not-seated-in-chamber',
] as const;
/** One of {@link POSITION_UNRESOLVED_REASONS}. */
export type PositionUnresolvedReason = (typeof POSITION_UNRESOLVED_REASONS)[number];

/** The resolution of one position or sponsor. */
export type PositionResolution =
  | {
      readonly kind: 'resolved';
      readonly legislatorId: string;
      /** The legislator's canonical Open States id (`legislators.source_id`). */
      readonly personId: string;
      readonly method: PositionResolutionMethod;
    }
  | { readonly kind: 'unresolved'; readonly reason: PositionUnresolvedReason };

/** One roll call to resolve. */
export interface VoteResolutionInput {
  readonly voteSourceId: string;
  readonly chamber: Chamber;
  /** 'YYYY-MM-DD'; the presiding officer is sought among those who held a seat that day. */
  readonly votedOn: string;
  /**
   * Σ of the source's own counts (VoteCountSummary.countedTotal), never count columns back-filled
   * from the printed names; null when unknown, which fails the elimination closed.
   */
  readonly countedTotal: number | null;
  readonly positions: readonly {
    readonly voterName: string;
    readonly voterPersonId: string | null;
  }[];
}

const tierMethod = (tier: NameMatchTier): PositionResolutionMethod => tier;

/** True when a printed name denotes the chamber's presiding officer ('Mr. Speaker'). */
export function isPresidingOfficerName(name: string, chamber: Chamber): boolean {
  const presidingKeys: readonly string[] = PRESIDING_OFFICER_NAME_KEYS[chamber];
  return presidingKeys.includes(normalizeNameKey(name));
}

function resolveWithPersonId(directory: VoterDirectory, personId: string): PositionResolution {
  const entry = resolveByPersonId(directory, personId);
  return entry === null
    ? { kind: 'unresolved', reason: 'unknown-person-id' }
    : resolvedAsPersonId(entry);
}

function resolvedAsPersonId(entry: VoterDirectoryEntry): PositionResolution {
  return {
    kind: 'resolved',
    legislatorId: entry.legislatorId,
    personId: entry.personIds[0],
    method: 'person-id',
  };
}

const NOT_SEATED_IN_CHAMBER: PositionResolution = {
  kind: 'unresolved',
  reason: 'not-seated-in-chamber',
};

/**
 * The chamber rule (M2-14) for a position carrying a person id. "Held a seat" is
 * {@link heldSeatOnWithOpenFirstTerm}: the legislator's earliest live term is open-ended backwards
 * when it is in the vote's chamber and its start is derived (D1; M2-21: a published start keeps its
 * date). Let `entry` be the id's legislator:
 *  a. it held a seat in `chamber` on `votedOn` → kept ('person-id');
 *  b. the printed name, matched within `chamber`, names `entry` itself → kept ('person-id'): the name
 *     agrees with upstream, so our term dates are the suspect (QA fails on it);
 *  c. the name names another legislator uniquely, who held a seat in `chamber` on `votedOn` → that
 *     legislator ('chamber-name'); requiring the seat keeps the rule from writing a position QA fails;
 *  d. otherwise, `entry` has no terms at all (a hydrated former member, seat unknown) → kept
 *     ('person-id'): nothing contradicts upstream (QA warns);
 *  e. otherwise → unresolved 'not-seated-in-chamber', never the other chamber's member.
 * An unknown id is 'unknown-person-id' and never falls through to names.
 */
function resolvePersonIdInChamber(
  directory: VoterDirectory,
  position: { readonly voterName: string; readonly voterPersonId: string },
  chamber: Chamber,
  votedOn: string,
): PositionResolution {
  const entry = resolveByPersonId(directory, position.voterPersonId);
  if (entry === null) {
    return { kind: 'unresolved', reason: 'unknown-person-id' };
  }
  if (heldSeatOnWithOpenFirstTerm(entry, chamber, votedOn)) {
    return resolvedAsPersonId(entry);
  }
  const byName = resolveName(directory, position.voterName, chamber);
  if (byName.kind === 'resolved') {
    if (byName.legislatorId === entry.legislatorId) {
      return resolvedAsPersonId(entry);
    }
    const target = findEntryByLegislatorId(directory, byName.legislatorId);
    if (target !== null && heldSeatOnWithOpenFirstTerm(target, chamber, votedOn)) {
      return {
        kind: 'resolved',
        legislatorId: target.legislatorId,
        personId: target.personIds[0],
        method: 'chamber-name',
      };
    }
  }
  return entry.terms.length === 0 ? resolvedAsPersonId(entry) : NOT_SEATED_IN_CHAMBER;
}

/**
 * True when the chamber rule rejects the upstream person id of this position: its legislator is
 * known but was not seated in the vote's chamber that day, and the printed name did not name that
 * same legislator (the rule's outcome is 'chamber-name' or 'not-seated-in-chamber'). The mapper keys
 * such a position by name whatever its final resolution (a later 'duplicate-legislator' included),
 * so a rejected id never becomes a `voter_key`.
 */
export function isPersonIdRejectedInChamber(
  directory: VoterDirectory,
  position: { readonly voterName: string; readonly voterPersonId: string | null },
  chamber: Chamber,
  votedOn: string,
): boolean {
  if (position.voterPersonId === null) {
    return false;
  }
  const resolution = resolvePersonIdInChamber(
    directory,
    { voterName: position.voterName, voterPersonId: position.voterPersonId },
    chamber,
    votedOn,
  );
  return resolution.kind === 'resolved'
    ? resolution.method === 'chamber-name'
    : resolution.reason === 'not-seated-in-chamber';
}

function resolveByNameInChamber(
  directory: VoterDirectory,
  name: string,
  chamber: Chamber | null,
): PositionResolution {
  const byName = resolveName(directory, name, chamber);
  return byName.kind === 'resolved'
    ? {
        kind: 'resolved',
        legislatorId: byName.legislatorId,
        personId: byName.personId,
        method: tierMethod(byName.tier),
      }
    : { kind: 'unresolved', reason: byName.reason };
}

function previousResolution(
  previous: PreviousPositionResolutions,
  voteSourceId: string,
  voterName: string,
): PositionResolution | null {
  const stored = previous.byVote.get(voteSourceId)?.get(normalizeNameKey(voterName));
  return stored === undefined ? null : { kind: 'resolved', ...stored, method: 'previous' };
}

const PRESIDING_OFFICER_UNDETERMINED: PositionResolution = {
  kind: 'unresolved',
  reason: 'presiding-officer-undetermined',
};

/** Step 5: two positions attributed to one legislator are both unresolved ('duplicate-legislator'). */
function markDuplicateLegislators(
  resolutions: readonly PositionResolution[],
): readonly PositionResolution[] {
  const counts = new Map<string, number>();
  for (const resolution of resolutions) {
    if (resolution.kind === 'resolved') {
      counts.set(resolution.legislatorId, (counts.get(resolution.legislatorId) ?? 0) + 1);
    }
  }
  return resolutions.map(
    (resolution): PositionResolution =>
      resolution.kind === 'resolved' && (counts.get(resolution.legislatorId) ?? 0) > 1
        ? { kind: 'unresolved', reason: 'duplicate-legislator' }
        : resolution,
  );
}

/**
 * The presiding officer by elimination. Every condition must hold, else null (fail closed):
 *  - this is the roll call's only presiding-officer name;
 *  - the source's own counts account for every printed name (no name was dropped);
 *  - every other position is resolved, so no unmatched member can be taken for the officer;
 *  - as many legislators held a seat in the chamber on the vote date (closed terms included) as
 *    there are printed names: exactly one seat is unaccounted for;
 *  - exactly one of those legislators is not attributed another position: that one.
 * A Speaker who has since left still held the seat that day and is found through the closed term;
 * a member seated after the vote does not count; a member recorded as seated too early next to the
 * member they replaced makes the seat count exceed the printed names, and the rule fails closed.
 */
function eliminatePresidingOfficer(
  directory: VoterDirectory,
  input: VoteResolutionInput,
  settled: readonly PositionResolution[],
  isPresiding: readonly boolean[],
): PositionResolution | null {
  const presidingPositionCount = isPresiding.filter(Boolean).length;
  if (presidingPositionCount !== 1 || input.countedTotal !== input.positions.length) {
    return null;
  }
  const othersResolved = settled.every(
    (resolution, index) => isPresiding[index] === true || resolution.kind === 'resolved',
  );
  if (!othersResolved) {
    return null;
  }
  const seated = directory.entries.filter((entry) =>
    heldSeatOn(entry, input.chamber, input.votedOn),
  );
  if (seated.length !== input.positions.length) {
    return null;
  }
  const resolvedLegislatorIds = new Set(
    settled.flatMap((resolution) =>
      resolution.kind === 'resolved' ? [resolution.legislatorId] : [],
    ),
  );
  const candidates = seated.filter((entry) => !resolvedLegislatorIds.has(entry.legislatorId));
  const [only] = candidates;
  if (candidates.length !== 1 || only === undefined) {
    return null;
  }
  return {
    kind: 'resolved',
    legislatorId: only.legislatorId,
    personId: only.personIds[0],
    method: 'presiding-officer',
  };
}

/**
 * One resolution per position, in input order:
 *  1. a person id: unknown → 'unknown-person-id' (reported for hydration; never falls through to
 *     names, so a departed "Smith" cannot become a current one). Known → the chamber rule
 *     ({@link resolvePersonIdInChamber}): kept when its legislator held a seat in the vote's chamber on
 *     the vote date, or when the printed name resolves to that same legislator; otherwise the printed
 *     name decides ('chamber-name' for a uniquely named, seated member, else 'not-seated-in-chamber';
 *     a legislator with no terms at all keeps the id);
 *  2. no person id → resolveName within the vote's chamber;
 *  3. presiding officer ('Mr. Speaker'): the stored resolution for (vote, name key) first, so a
 *     `--full` rerun never overwrites an earlier attribution; else by elimination only (never by
 *     alias, so a stale upstream "Mr. Speaker" alias cannot misattribute after a change of
 *     Speaker), when every condition of {@link eliminatePresidingOfficer} holds; else
 *     'presiding-officer-undetermined';
 *  4. previous: for other names, the stored resolution for (vote, name key) when step 2 failed
 *     (steps 3–4 apply only to positions without a person id);
 *  5. two positions resolved to one legislator → both 'duplicate-legislator'.
 * Other positions are settled (1, 2, 4, 5) before the elimination, so it sees the whole roll call.
 */
export function resolveVotePositions(
  directory: VoterDirectory,
  input: VoteResolutionInput,
  previous: PreviousPositionResolutions,
): readonly PositionResolution[] {
  const isPresiding = input.positions.map(
    (position) =>
      position.voterPersonId === null && isPresidingOfficerName(position.voterName, input.chamber),
  );
  // Everyone but the presiding officer first (steps 1, 2, 4, 5), so the elimination sees the
  // whole roll call; presiding-officer positions wait with a provisional 'undetermined'.
  const settled = markDuplicateLegislators(
    input.positions.map((position, index): PositionResolution => {
      if (position.voterPersonId !== null) {
        return resolvePersonIdInChamber(
          directory,
          { voterName: position.voterName, voterPersonId: position.voterPersonId },
          input.chamber,
          input.votedOn,
        );
      }
      if (isPresiding[index] === true) {
        return PRESIDING_OFFICER_UNDETERMINED;
      }
      const byName = resolveByNameInChamber(directory, position.voterName, input.chamber);
      return byName.kind === 'resolved'
        ? byName
        : (previousResolution(previous, input.voteSourceId, position.voterName) ?? byName);
    }),
  );
  const eliminated = eliminatePresidingOfficer(directory, input, settled, isPresiding);
  const complete = settled.map((resolution, index): PositionResolution => {
    if (isPresiding[index] !== true) {
      return resolution;
    }
    const voterName = input.positions[index]?.voterName ?? '';
    return previousResolution(previous, input.voteSourceId, voterName) ?? eliminated ?? resolution;
  });
  return markDuplicateLegislators(complete);
}

/**
 * Sponsors: the same fail-closed person-id rule, then resolveName within the role's chamber
 * (null = either chamber).
 */
export function resolveSponsor(
  directory: VoterDirectory,
  sponsor: OpenStatesSponsorshipRecord,
  chamber: Chamber | null,
): PositionResolution {
  return sponsor.personId === null
    ? resolveByNameInChamber(directory, sponsor.name, chamber)
    : resolveWithPersonId(directory, sponsor.personId);
}
