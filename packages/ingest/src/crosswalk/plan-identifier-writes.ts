import type { DesiredIdentifier } from './map-legislator-identifiers.js';

/** A stored `legislator_identifiers` row (any scheme, any source). */
export interface ExistingIdentifier {
  readonly legislatorId: string;
  readonly scheme: string;
  readonly value: string;
}

/** A desired row whose (scheme, value) belongs to another legislator: not written. */
export interface IdentifierConflict {
  readonly desired: DesiredIdentifier;
  readonly heldByLegislatorId: string;
}

/** What the crosswalk will write. */
export interface IdentifierWritePlan {
  /** Insert, or change the value of, (legislator_id, scheme). */
  readonly writes: readonly DesiredIdentifier[];
  /** Of `writes`, how many are inserts. */
  readonly newRows: number;
  readonly unchanged: number;
  /** (scheme, value) already held, or claimed twice: never written. */
  readonly conflicts: readonly IdentifierConflict[];
}

function schemeValueKey(scheme: string, value: string): string {
  return JSON.stringify([scheme, value]);
}

function legislatorSchemeKey(legislatorId: string, scheme: string): string {
  return JSON.stringify([legislatorId, scheme]);
}

/**
 * Pure. Never plans a delete. A desired row is a conflict when its (scheme, value) is stored for
 * another legislator, or when two desired rows claim the same (scheme, value) for different
 * legislators; conflicts are left out, so the unique (scheme, value) constraint cannot fire during
 * the write and one bad pair never rolls back the whole crosswalk transaction. Otherwise the row
 * is unchanged (same value stored), an update (another value stored for that scheme) or an insert.
 */
export function planIdentifierWrites(
  desired: readonly DesiredIdentifier[],
  existing: readonly ExistingIdentifier[],
): IdentifierWritePlan {
  const holderBySchemeValue = new Map(
    existing.map((row) => [schemeValueKey(row.scheme, row.value), row.legislatorId]),
  );
  const valueByLegislatorScheme = new Map(
    existing.map((row) => [legislatorSchemeKey(row.legislatorId, row.scheme), row.value]),
  );
  const claimants = new Map<string, ReadonlySet<string>>();
  for (const row of desired) {
    const key = schemeValueKey(row.scheme, row.value);
    claimants.set(key, new Set([...(claimants.get(key) ?? []), row.legislatorId]));
  }

  const writes: DesiredIdentifier[] = [];
  const conflicts: IdentifierConflict[] = [];
  let newRows = 0;
  let unchanged = 0;
  for (const row of desired) {
    const key = schemeValueKey(row.scheme, row.value);
    const holder = holderBySchemeValue.get(key);
    const otherClaimant = [...(claimants.get(key) ?? [])].find(
      (legislatorId) => legislatorId !== row.legislatorId,
    );
    if (holder !== undefined && holder !== row.legislatorId) {
      conflicts.push({ desired: row, heldByLegislatorId: holder });
      continue;
    }
    if (otherClaimant !== undefined) {
      conflicts.push({ desired: row, heldByLegislatorId: otherClaimant });
      continue;
    }
    const stored = valueByLegislatorScheme.get(legislatorSchemeKey(row.legislatorId, row.scheme));
    if (stored === row.value) {
      unchanged += 1;
      continue;
    }
    if (stored === undefined) {
      newRows += 1;
    }
    writes.push(row);
  }
  return { writes, newRows, unchanged, conflicts };
}
