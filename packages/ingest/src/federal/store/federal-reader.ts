/**
 * Bulk reads for the federal steps: one query each, so the per-item loops never do N+1 selects.
 * Every read over a removable table applies `notRemoved` (M1-10).
 */
import {
  bills,
  billVersions,
  type Database,
  type DatabaseExecutor,
  legislators,
  notRemoved,
  sponsorships,
  terms,
  votes,
} from '@just-us/db';
import { and, eq, isNotNull, isNull, max } from 'drizzle-orm';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import { loadLegislatorIdsByIdentifier } from '../../common/legislator-resolution.js';
import { parseBillSourceId } from '../bill-types.js';
import { type CongressSession, congressTermSourceRef } from '../calendar.js';
import { easternCalendarDate } from '../eastern-time.js';
import type { TrackedMember } from '../mappers/records.js';
import { bioguideIdOfSponsorshipKey } from '../mappers/sponsorship-keys.js';
import { type HydrationCandidate, orderHydrationCandidates } from '../steps/hydration-queue.js';

/** A stored sponsorship of a partial bill, as the partial loader writes it. */
export interface StoredSponsorship {
  readonly sourceKey: string;
  readonly legislatorId: string | null;
  readonly sponsorName: string;
  readonly role: string;
  readonly isPrimary: boolean;
  readonly chamber: string | null;
  readonly sponsoredOn: string | null;
  readonly withdrawnOn: string | null;
  readonly isOriginalCosponsor: boolean | null;
}

/** A stored federal bill. `partial` is set only while `detail_fetched_at` is null. */
export interface StoredBill {
  readonly id: string;
  readonly sourceId: string;
  readonly detailFetchedAt: Date | null;
  /** Hydrated: the detail's `updateDateIncludingText` at the last hydration. */
  readonly sourceUpdatedAt: Date | null;
  readonly partial: {
    /** The columns discovery manages, as stored. */
    readonly row: Readonly<Record<string, unknown>>;
    /** Live sponsorships. */
    readonly sponsorships: readonly StoredSponsorship[];
  } | null;
}

/** A stored House vote. */
export interface StoredVote {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceUpdatedAt: Date | null;
}

/** The federal steps' reads. */
export interface FederalReader {
  readonly findCongressSessionId: (congress: number) => Promise<string | null>;
  /** `congress_gov` legislators with a live 'congress:N' term, active or not. */
  readonly trackedMembers: (congress: number) => Promise<readonly TrackedMember[]>;
  /** bioguide id → legislator id (the 'bioguide' identifiers). */
  readonly legislatorIdsByBioguide: () => Promise<ReadonlyMap<string, string>>;
  /** The session's federal bills by source id. */
  readonly storedBills: (sessionId: string) => Promise<ReadonlyMap<string, StoredBill>>;
  /**
   * `${billSourceId}|${role}|${bioguideId}` of hydrated bills' live sponsorships, withdrawn ones
   * included (M1-08 P2): a member's cosponsored list keeps showing a withdrawn bill, and that must
   * not force a refresh on every run. A rejoin changes the bill's updateDate, so the update feed
   * refreshes the bill and the rejoin gets its own `cosponsor:{bioguide}:{date}` row.
   */
  readonly hydratedIndianaPairs: (sessionId: string) => Promise<ReadonlySet<string>>;
  /** Hydration candidates in queue order (see the design §4.3 D.1). */
  readonly hydrationCandidates: (input: {
    readonly sessionId: string;
    readonly now: Date;
    readonly limit: number;
  }) => Promise<readonly HydrationCandidate[]>;
  readonly storedHouseVotes: (
    sessionId: string,
    session: CongressSession,
  ) => Promise<ReadonlyMap<string, StoredVote>>;
  readonly maxStoredRollCall: (
    sessionId: string,
    session: CongressSession,
  ) => Promise<number | null>;
}

/** The columns of a partial bill the discovery loader manages (and the fast path compares). */
export const PARTIAL_BILL_MANAGED_COLUMNS = [
  'sessionId',
  'chamber',
  'billType',
  'number',
  'identifier',
  'slug',
  'title',
  'policyArea',
  'introducedOn',
  'latestActionOn',
  'latestActionText',
  'sourceUrl',
  'raw',
] as const;

/** A tracked-state pair of a hydrated bill. */
export function hydratedPairKey(billSourceId: string, role: string, bioguideId: string): string {
  return `${billSourceId}|${role}|${bioguideId}`;
}

function federalBillsOfSession(sessionId: string) {
  return and(eq(bills.source, 'congress_gov'), eq(bills.sessionId, sessionId));
}

async function readStoredBills(
  db: DatabaseExecutor,
  sessionId: string,
): Promise<ReadonlyMap<string, StoredBill>> {
  const rows = await db
    .select({
      id: bills.id,
      sourceId: bills.sourceId,
      detailFetchedAt: bills.detailFetchedAt,
      sourceUpdatedAt: bills.sourceUpdatedAt,
      sessionId: bills.sessionId,
      chamber: bills.chamber,
      billType: bills.billType,
      number: bills.number,
      identifier: bills.identifier,
      slug: bills.slug,
      title: bills.title,
      policyArea: bills.policyArea,
      introducedOn: bills.introducedOn,
      latestActionOn: bills.latestActionOn,
      latestActionText: bills.latestActionText,
      sourceUrl: bills.sourceUrl,
      raw: bills.raw,
    })
    .from(bills)
    .where(federalBillsOfSession(sessionId));
  const partialSponsorships = await db
    .select({
      billId: sponsorships.billId,
      sourceKey: sponsorships.sourceKey,
      legislatorId: sponsorships.legislatorId,
      sponsorName: sponsorships.sponsorName,
      role: sponsorships.role,
      isPrimary: sponsorships.isPrimary,
      chamber: sponsorships.chamber,
      sponsoredOn: sponsorships.sponsoredOn,
      withdrawnOn: sponsorships.withdrawnOn,
      isOriginalCosponsor: sponsorships.isOriginalCosponsor,
    })
    .from(sponsorships)
    .innerJoin(bills, eq(bills.id, sponsorships.billId))
    .where(
      and(
        federalBillsOfSession(sessionId),
        isNull(bills.detailFetchedAt),
        notRemoved(sponsorships),
      ),
    );
  const sponsorshipsByBill = new Map<string, StoredSponsorship[]>();
  for (const { billId, ...sponsorship } of partialSponsorships) {
    sponsorshipsByBill.set(billId, [...(sponsorshipsByBill.get(billId) ?? []), sponsorship]);
  }
  return new Map(
    rows.map(({ id, sourceId, detailFetchedAt, sourceUpdatedAt, ...managed }) => [
      sourceId,
      {
        id,
        sourceId,
        detailFetchedAt,
        sourceUpdatedAt,
        partial:
          detailFetchedAt === null
            ? { row: managed, sponsorships: sponsorshipsByBill.get(id) ?? [] }
            : null,
      },
    ]),
  );
}

/** Creates the reader over `db`. */
export function createFederalReader(db: Database): FederalReader {
  const reader: FederalReader = {
    findCongressSessionId: (congress) => findLegislativeSessionId(db, 'federal', String(congress)),
    trackedMembers: async (congress) => {
      const rows = await db
        .selectDistinct({
          legislatorId: legislators.id,
          bioguideId: legislators.sourceId,
          displayName: legislators.displayName,
        })
        .from(legislators)
        .innerJoin(terms, and(eq(terms.legislatorId, legislators.id), notRemoved(terms)))
        .where(
          and(
            eq(legislators.source, 'congress_gov'),
            eq(terms.sourceRef, congressTermSourceRef(congress)),
          ),
        );
      return rows.toSorted((left, right) => (left.bioguideId < right.bioguideId ? -1 : 1));
    },
    legislatorIdsByBioguide: () => loadLegislatorIdsByIdentifier(db, 'bioguide'),
    storedBills: (sessionId) => readStoredBills(db, sessionId),
    hydratedIndianaPairs: async (sessionId) => {
      const rows = await db
        .select({
          billSourceId: bills.sourceId,
          role: sponsorships.role,
          sourceKey: sponsorships.sourceKey,
        })
        .from(sponsorships)
        .innerJoin(bills, eq(bills.id, sponsorships.billId))
        .where(
          and(
            federalBillsOfSession(sessionId),
            isNotNull(bills.detailFetchedAt),
            notRemoved(sponsorships),
          ),
        );
      return new Set(
        rows.flatMap((row) => {
          const bioguideId = bioguideIdOfSponsorshipKey(row.sourceKey);
          return bioguideId === undefined
            ? []
            : [hydratedPairKey(row.billSourceId, row.role, bioguideId)];
        }),
      );
    },
    hydrationCandidates: async ({ sessionId, now, limit }) => {
      if (limit <= 0) {
        return [];
      }
      const billRows = await db
        .select({
          id: bills.id,
          sourceId: bills.sourceId,
          detailFetchedAt: bills.detailFetchedAt,
          introducedOn: bills.introducedOn,
          latestActionOn: bills.latestActionOn,
        })
        .from(bills)
        .where(federalBillsOfSession(sessionId));
      const idsOf = (rows: readonly { readonly billId: string | null }[]): ReadonlySet<string> =>
        new Set(rows.flatMap((row) => (row.billId === null ? [] : [row.billId])));
      const voted = idsOf(
        await db
          .selectDistinct({ billId: votes.billId })
          .from(votes)
          .innerJoin(bills, eq(bills.id, votes.billId))
          .where(and(federalBillsOfSession(sessionId), notRemoved(votes))),
      );
      const sponsored = idsOf(
        await db
          .selectDistinct({ billId: sponsorships.billId })
          .from(sponsorships)
          .innerJoin(bills, eq(bills.id, sponsorships.billId))
          .where(
            and(
              federalBillsOfSession(sessionId),
              eq(sponsorships.isPrimary, true),
              notRemoved(sponsorships),
            ),
          ),
      );
      const versioned = idsOf(
        await db
          .selectDistinct({ billId: billVersions.billId })
          .from(billVersions)
          .innerJoin(bills, eq(bills.id, billVersions.billId))
          .where(and(federalBillsOfSession(sessionId), notRemoved(billVersions))),
      );
      const rows = billRows.flatMap((row) => {
        const key = parseBillSourceId(row.sourceId);
        return key === undefined
          ? []
          : [
              {
                sourceId: row.sourceId,
                key,
                detailFetchedAt: row.detailFetchedAt,
                introducedOn: row.introducedOn,
                latestActionOn: row.latestActionOn,
                hasVote: voted.has(row.id),
                hasPrimarySponsor: sponsored.has(row.id),
                hasVersion: versioned.has(row.id),
              },
            ];
      });
      return orderHydrationCandidates(rows, { today: easternCalendarDate(now), now, limit });
    },
    storedHouseVotes: async (sessionId, session) => {
      const rows = await db
        .select({ id: votes.id, sourceId: votes.sourceId, sourceUpdatedAt: votes.sourceUpdatedAt })
        .from(votes)
        .where(
          and(
            eq(votes.source, 'congress_gov'),
            eq(votes.chamber, 'house'),
            eq(votes.sessionId, sessionId),
            eq(votes.congressSession, session),
            notRemoved(votes),
          ),
        );
      return new Map(rows.map((row) => [row.sourceId, row]));
    },
    maxStoredRollCall: async (sessionId, session) => {
      const [row] = await db
        .select({ highest: max(votes.rollCallNumber) })
        .from(votes)
        .where(
          and(
            eq(votes.source, 'congress_gov'),
            eq(votes.chamber, 'house'),
            eq(votes.sessionId, sessionId),
            eq(votes.congressSession, session),
            notRemoved(votes),
          ),
        );
      return row?.highest ?? null;
    },
  };
  return Object.freeze(reader);
}
