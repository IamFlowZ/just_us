/** Integration-test helpers: reference data, members loaded through the real path, table snapshots. */
import { type Database, type DatabaseExecutor, seedAll } from '@just-us/db';
import { getTableName } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { memberUrl } from '../congress-gov/congress-gov-urls.js';
import { memberDetailSchema } from '../congress-gov/schemas/members.js';
import { mapMember } from '../mappers/member-mapper.js';
import { loadMember } from '../store/member-loader.js';
import { readJsonFixture } from './federal-fixtures.js';

/** The 11 recorded members. */
export const DELEGATION_BIOGUIDE_IDS = [
  'B001299',
  'B001307',
  'C001072',
  'H001093',
  'M001214',
  'M001233',
  'S000929',
  'S001188',
  'S001229',
  'Y000064',
  'Y000067',
] as const;

/** Districts and the tracked sessions (M1-02's seed). */
export async function seedReferenceData(db: DatabaseExecutor): Promise<void> {
  await seedAll(db);
}

/** Loads recorded members through mapMember + loadMember; returns bioguide id → legislator id. */
export async function loadRecordedMembers(
  db: Database,
  bioguideIds: readonly string[],
  congress = 119,
): Promise<ReadonlyMap<string, string>> {
  const ids = new Map<string, string>();
  for (const bioguideId of bioguideIds) {
    const detail = await readJsonFixture(memberUrl(bioguideId), memberDetailSchema);
    const loaded = await loadMember(
      db,
      mapMember(detail.value.member, { congress, stateCode: 'IN' }),
    );
    ids.set(bioguideId, loaded.legislatorId);
  }
  return ids;
}

/** Every row of `table`, ordered by its first column's text (for before/after equality, `updated_at` included). */
export async function snapshotTable(
  db: DatabaseExecutor,
  table: PgTable,
): Promise<readonly unknown[]> {
  const rows = await db.select().from(table);
  return rows.toSorted((left, right) => {
    const leftText = JSON.stringify(left);
    const rightText = JSON.stringify(right);
    return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
  });
}

/** A short label for assertion messages. */
export function tableLabel(table: PgTable): string {
  return getTableName(table);
}
