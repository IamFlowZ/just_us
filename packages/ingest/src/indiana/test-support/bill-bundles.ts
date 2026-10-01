/**
 * Test support: bill bundles mapped from the recorded bills, loaded against the test database.
 */
import { randomUUID } from 'node:crypto';
import { type Database, legislativeSessions } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { type BillBundle, mapBillRecord } from '../map/map-bill.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import {
  NO_PREVIOUS_RESOLUTIONS,
  type PreviousPositionResolutions,
} from '../resolve/resolve-vote-positions.js';
import { buildVoterDirectory, type VoterDirectory } from '../resolve/voter-directory.js';
import { RECORDED_AT } from './recorded-fixtures.js';

/** The seeded 2026 session's id. */
export async function readSession2026Id(db: Database): Promise<string> {
  const [row] = await db
    .select({ id: legislativeSessions.id })
    .from(legislativeSessions)
    .where(and(eq(legislativeSessions.level, 'state'), eq(legislativeSessions.identifier, '2026')));
  if (row === undefined) {
    throw new Error('Seed the database first: no 2026 session');
  }
  return row.id;
}

/** Maps a (possibly altered) recorded bill; throws on a mapping failure. */
export function bundleOf(
  bill: OpenStatesBillDto,
  sessionId: string,
  options: {
    readonly directory?: VoterDirectory;
    readonly previous?: PreviousPositionResolutions;
    readonly fetchedAt?: string;
  } = {},
): BillBundle {
  const mapped = mapBillRecord(toBillRecordFromApi(bill, options.fetchedAt ?? RECORDED_AT), {
    sessionId,
    sessionIdentifier: '2026',
    directory: options.directory ?? buildVoterDirectory([]),
    previous: options.previous ?? NO_PREVIOUS_RESOLUTIONS,
  });
  if (!mapped.ok) {
    throw new Error(`${mapped.error.kind}: ${mapped.error.message}`);
  }
  return mapped.value;
}

/** A copy of a recorded bill with every upstream sub-object UUID regenerated (as upstream does). */
export function withRegeneratedUuids(bill: OpenStatesBillDto): OpenStatesBillDto {
  return {
    ...bill,
    actions: bill.actions.map((action) => ({ ...action, id: randomUUID() })),
    sponsorships: bill.sponsorships.map((sponsorship) => ({ ...sponsorship, id: randomUUID() })),
    versions: bill.versions.map((version) => ({ ...version, id: randomUUID() })),
    votes: bill.votes.map((vote) => ({
      ...vote,
      id: `ocd-vote/${randomUUID()}`,
      votes: vote.votes.map((position) => ({ ...position, id: randomUUID() })),
    })),
  };
}
