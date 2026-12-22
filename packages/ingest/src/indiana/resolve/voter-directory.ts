/**
 * The voter directory (design §3.9): every Open States legislator we hold, indexed by person id and
 * by name keys in three tiers, built once per run from `legislators` (their `raw.other_names`) and
 * `terms`. Pure: the loader reads the rows, this module only indexes and matches.
 */
import type { Chamber, TermDateSource } from '@just-us/db';
import { normalizeNameKey } from '../map/names.js';
import {
  earliestStartOn,
  termSeatsOn,
  termSeatsOnWithOpenFirstTerm,
} from './open-first-term-allowance.js';

/**
 * One live (not removed) term. `endOn` is the inclusive last day in office, null while the seat is
 * held: "held on D" ⇔ startOn ≤ D and (endOn is null or D ≤ endOn) (see map/term-dates.ts).
 */
export interface VoterDirectoryTerm {
  readonly chamber: Chamber;
  readonly startOn: string;
  readonly endOn: string | null;
  /** M2-17/M2-21: who set startOn; only a derived earliest start is open-ended backwards. */
  readonly startSource: TermDateSource;
}

/** One legislator as the resolver sees it. */
export interface VoterDirectoryEntry {
  readonly legislatorId: string;
  /** `legislators.source_id` first, then merged-away ids from `raw.other_identifiers` (scheme 'openstates'). */
  readonly personIds: readonly [string, ...string[]];
  readonly displayName: string;
  readonly givenName: string | null;
  readonly familyName: string | null;
  /** `raw.other_names[].name`. */
  readonly otherNames: readonly string[];
  /** Chambers of all live terms; empty = unknown (hydrated former members), eligible in both. */
  readonly chambers: readonly Chamber[];
  /**
   * Every live term, open and closed: who held a seat on a vote date feeds the presiding-officer
   * rule. Empty for hydrated former members, whose seats are unknown.
   */
  readonly terms: readonly VoterDirectoryTerm[];
  /** `legislators.slug`; null for dry-run placeholders and test-built entries. Used in log lines only. */
  readonly slug: string | null;
}

/** Name-match tiers, most specific first. */
export const NAME_MATCH_TIERS = ['alias', 'generated', 'family-name'] as const;
/** One of {@link NAME_MATCH_TIERS}. */
export type NameMatchTier = (typeof NAME_MATCH_TIERS)[number];

/** A person id that more than one stored legislator claims (a data bug upstream of us). */
export interface PersonIdConflict {
  readonly personId: string;
  /** Every legislator claiming it, in entry order. */
  readonly legislatorIds: readonly string[];
}

/** The directory: entries plus lookup indexes. */
export interface VoterDirectory {
  readonly entries: readonly VoterDirectoryEntry[];
  /** Person id → its one claimant; a conflicting id is left out, so it resolves to nobody. */
  readonly byPersonId: ReadonlyMap<string, VoterDirectoryEntry>;
  readonly byTierKey: {
    readonly [Tier in NameMatchTier]: ReadonlyMap<string, readonly VoterDirectoryEntry[]>;
  };
  /** Ids dropped from `byPersonId` because several legislators claim them; the run reports them. */
  readonly personIdConflicts: readonly PersonIdConflict[];
}

/** Result of matching one printed name. */
export type NameResolution =
  | {
      readonly kind: 'resolved';
      readonly legislatorId: string;
      readonly personId: string;
      readonly tier: NameMatchTier;
    }
  | {
      readonly kind: 'unresolved';
      readonly reason: 'no-match' | 'ambiguous';
      readonly candidateCount: number;
    };

/** Given names this short (after normalisation, without spaces) also key as a whole: 'J.D.' → 'jd'. */
const MAXIMUM_COMPACT_GIVEN_NAME_LENGTH = 3;
const SPACES = / /g;

function nonEmptyKeys(keys: readonly string[]): readonly string[] {
  return [...new Set(keys.filter((key) => key.length > 0))];
}

/**
 * Keys per entry and tier:
 *  alias:       display name, each other_name, `${given} ${family}` ('greg walker', 'walker g' when curated)
 *  generated:   `${family} ${g}`, `${family} ${compactGiven}` (≤ 3 letters), `${g} ${family}` ('walker g', 'ford jd', 'g walker')
 *  family-name: `${family}` ('leising', 'garcia wilburn')
 */
export function buildTierKeys(entry: VoterDirectoryEntry): {
  readonly [Tier in NameMatchTier]: readonly string[];
} {
  const family = normalizeNameKey(entry.familyName ?? '');
  const given = normalizeNameKey(entry.givenName ?? '');
  const initial = given.slice(0, 1);
  const compactGiven = given.replace(SPACES, '');
  const alias = nonEmptyKeys([
    normalizeNameKey(entry.displayName),
    ...entry.otherNames.map(normalizeNameKey),
    given.length > 0 && family.length > 0 ? `${given} ${family}` : '',
  ]);
  const generated =
    family.length === 0 || initial.length === 0
      ? []
      : nonEmptyKeys([
          `${family} ${initial}`,
          compactGiven.length <= MAXIMUM_COMPACT_GIVEN_NAME_LENGTH
            ? `${family} ${compactGiven}`
            : '',
          `${initial} ${family}`,
        ]);
  return { alias, generated, 'family-name': nonEmptyKeys([family]) };
}

function indexByKey(
  entries: readonly VoterDirectoryEntry[],
  keysOf: (entry: VoterDirectoryEntry) => readonly string[],
): ReadonlyMap<string, readonly VoterDirectoryEntry[]> {
  const index = new Map<string, VoterDirectoryEntry[]>();
  for (const entry of entries) {
    for (const key of keysOf(entry)) {
      const bucket = index.get(key);
      if (bucket === undefined) {
        index.set(key, [entry]);
      } else if (!bucket.includes(entry)) {
        bucket.push(entry);
      }
    }
  }
  return index;
}

/**
 * Indexes the entries. A person id claimed by two or more legislators (a data bug upstream of us)
 * is dropped from `byPersonId` and listed in `personIdConflicts`, rather than failing every run:
 * positions carrying it stay unresolved ('unknown-person-id'), never attributed to either claimant.
 */
export function buildVoterDirectory(entries: readonly VoterDirectoryEntry[]): VoterDirectory {
  const claimantsByPersonId = new Map<string, VoterDirectoryEntry[]>();
  for (const entry of entries) {
    for (const personId of entry.personIds) {
      const claimants = claimantsByPersonId.get(personId);
      if (claimants === undefined) {
        claimantsByPersonId.set(personId, [entry]);
      } else if (!claimants.some((claimant) => claimant.legislatorId === entry.legislatorId)) {
        claimants.push(entry);
      }
    }
  }
  const byPersonId = new Map<string, VoterDirectoryEntry>();
  const personIdConflicts: PersonIdConflict[] = [];
  for (const [personId, claimants] of claimantsByPersonId) {
    const [only] = claimants;
    if (claimants.length === 1 && only !== undefined) {
      byPersonId.set(personId, only);
    } else {
      personIdConflicts.push({
        personId,
        legislatorIds: claimants.map((claimant) => claimant.legislatorId),
      });
    }
  }
  const tierKeys = new Map(entries.map((entry) => [entry, buildTierKeys(entry)]));
  const keysFor =
    (tier: NameMatchTier) =>
    (entry: VoterDirectoryEntry): readonly string[] =>
      tierKeys.get(entry)?.[tier] ?? [];
  return {
    entries,
    byPersonId,
    byTierKey: {
      alias: indexByKey(entries, keysFor('alias')),
      generated: indexByKey(entries, keysFor('generated')),
      'family-name': indexByKey(entries, keysFor('family-name')),
    },
    personIdConflicts,
  };
}

/** The entry that owns `personId` (its own or a merged-away id), or null. */
export function resolveByPersonId(
  directory: VoterDirectory,
  personId: string,
): VoterDirectoryEntry | null {
  return directory.byPersonId.get(personId) ?? null;
}

/** The entry with this legislator id, or null. */
export function findEntryByLegislatorId(
  directory: VoterDirectory,
  legislatorId: string,
): VoterDirectoryEntry | null {
  return directory.entries.find((entry) => entry.legislatorId === legislatorId) ?? null;
}

/** True when one of the entry's live terms held a seat in `chamber` on `date` ('YYYY-MM-DD'). */
export function heldSeatOn(entry: VoterDirectoryEntry, chamber: Chamber, date: string): boolean {
  return entry.terms.some((term) => term.chamber === chamber && termSeatsOn(term, date));
}

/**
 * The chamber rule's seat test (M2-14 §3.2, D1; narrowed by M2-21). Like {@link heldSeatOn}, except
 * that the legislator's earliest live term overall is open-ended backwards when it is in `chamber`
 * and its start is derived: its `startOn` is ignored, its `endOn` still bounds. A derived start is a
 * sync lower bound (map/term-dates.ts): a database first synced after an election starts every term
 * on the day after it, though the member may have sat long before. A published start is a date Open
 * States states, so it keeps its start. A later term (a chamber mover's second chamber) keeps its
 * start too, so a mover's House id on a Senate vote before the move is still rejected. The rule lives
 * in `open-first-term-allowance.ts`; the QA checks use its SQL twin. The presiding-officer
 * elimination keeps {@link heldSeatOn}: a member seated after the vote must not count there.
 */
export function heldSeatOnWithOpenFirstTerm(
  entry: VoterDirectoryEntry,
  chamber: Chamber,
  date: string,
): boolean {
  const earliest = earliestStartOn(entry.terms);
  return entry.terms.some(
    (term) => term.chamber === chamber && termSeatsOnWithOpenFirstTerm(term, earliest, date),
  );
}

/** An entry may stand for a voter in `chamber` (null = any chamber; no known chamber = any chamber). */
export function isEligibleInChamber(entry: VoterDirectoryEntry, chamber: Chamber | null): boolean {
  return chamber === null || entry.chambers.length === 0 || entry.chambers.includes(chamber);
}

/**
 * Matches a printed name within a chamber. The first tier with any chamber-eligible candidate
 * decides: exactly one → resolved; more → 'ambiguous', with no fall-through to looser tiers, so
 * 'Walker' with two Senate Walkers stays unresolved rather than guessing.
 */
export function resolveName(
  directory: VoterDirectory,
  name: string,
  chamber: Chamber | null,
): NameResolution {
  const key = normalizeNameKey(name);
  if (key.length === 0) {
    return { kind: 'unresolved', reason: 'no-match', candidateCount: 0 };
  }
  for (const tier of NAME_MATCH_TIERS) {
    const candidates = (directory.byTierKey[tier].get(key) ?? []).filter((entry) =>
      isEligibleInChamber(entry, chamber),
    );
    const [only] = candidates;
    if (candidates.length === 1 && only !== undefined) {
      return {
        kind: 'resolved',
        legislatorId: only.legislatorId,
        personId: only.personIds[0],
        tier,
      };
    }
    if (candidates.length > 1) {
      return { kind: 'unresolved', reason: 'ambiguous', candidateCount: candidates.length };
    }
  }
  return { kind: 'unresolved', reason: 'no-match', candidateCount: 0 };
}
