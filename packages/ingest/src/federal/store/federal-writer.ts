/**
 * The federal steps' writes behind one interface, so a dry run swaps in a writer that writes nothing.
 * Every method is one transaction (or none).
 */
import type { Database } from '@just-us/db';
import {
  ensureLegislativeSession,
  type LegislativeSessionRow,
} from '../../common/legislative-sessions.js';
import { congressEndDate, congressSessionName, congressStartDate } from '../calendar.js';
import type { HydratedBillRecord } from '../mappers/bill-detail-mapper.js';
import type { PartialBillRecord } from '../mappers/member-legislation-mapper.js';
import type { MappedMember } from '../mappers/member-mapper.js';
import type { MappedVote } from '../mappers/vote-common.js';
import { loadHydratedBill, loadPartialBill, touchBillDetailFetchedAt } from './bill-loader.js';
import type { StoredBill, StoredVote } from './federal-reader.js';
import type { LoadResult } from './load-result.js';
import {
  deactivateMissingMembers,
  type LoadedMember,
  loadMember,
  type MemberDeactivation,
} from './member-loader.js';
import { type LoadedVote, loadVote } from './vote-loader.js';

/** The federal steps' writes. */
export interface FederalWriter {
  /** Upserts the congress's `legislative_sessions` row on (federal, '119') and returns its id. */
  readonly ensureCongressSession: (congress: number) => Promise<string>;
  readonly loadMember: (member: MappedMember) => Promise<LoadedMember>;
  readonly deactivateMissingMembers: (input: {
    readonly presentBioguideIds: ReadonlySet<string>;
    readonly detectedOn: string;
  }) => Promise<MemberDeactivation>;
  /** Discovery's write; `stored` is the bulk-read state (the unchanged fast path compares it). */
  readonly loadPartialBill: (
    record: PartialBillRecord,
    stored: StoredBill | undefined,
  ) => Promise<LoadResult>;
  readonly loadHydratedBill: (
    record: HydratedBillRecord,
    stored: StoredBill | undefined,
  ) => Promise<LoadResult>;
  /** The §4.4 short-circuit: the source has not changed; record only that we looked. */
  readonly touchBillDetailFetchedAt: (billId: string, fetchedAt: Date) => Promise<void>;
  readonly loadVote: (vote: MappedVote, stored: StoredVote | undefined) => Promise<LoadedVote>;
}

/** The `legislative_sessions` row of a congress (byte-equal to the M1-02 seed for the 119th). */
export function congressSessionRow(congress: number): LegislativeSessionRow {
  return {
    level: 'federal',
    identifier: String(congress),
    name: congressSessionName(congress),
    classification: 'regular',
    startOn: congressStartDate(congress),
    endOn: congressEndDate(congress),
  };
}

/** The writer over the database. */
export function createDatabaseFederalWriter(db: Database): FederalWriter {
  const writer: FederalWriter = {
    ensureCongressSession: (congress) => ensureLegislativeSession(db, congressSessionRow(congress)),
    loadMember: (member) => loadMember(db, member),
    deactivateMissingMembers: (input) => deactivateMissingMembers(db, input),
    loadPartialBill: (record, stored) => loadPartialBill(db, record, stored),
    loadHydratedBill: (record) => loadHydratedBill(db, record),
    touchBillDetailFetchedAt: (billId, fetchedAt) =>
      touchBillDetailFetchedAt(db, billId, fetchedAt),
    loadVote: (vote) => loadVote(db, vote),
  };
  return Object.freeze(writer);
}
