/**
 * The dry-run writer: same fetches, mapping and change detection, no writes. Each load answers from
 * the stored state: `inserted` when the root is absent, otherwise `updated` or `unchanged` by the
 * same pure row diff the loaders use.
 */
import {
  bills,
  type Database,
  legislatorIdentifiers,
  legislators,
  notRemoved,
  terms,
} from '@just-us/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { findLegislativeSessionId } from '../../common/legislative-sessions.js';
import { congressTermSourceRef } from '../calendar.js';
import { isPartialBillUnchanged } from './bill-loader.js';
import type { FederalWriter } from './federal-writer.js';
import { UNCHANGED_LOAD } from './load-result.js';
import { LEGISLATOR_MANAGED_COLUMNS } from './member-loader.js';
import { isStoredRowEqual } from './row-diff.js';

/** Ids handed out for rows a dry run would create. */
export const DRY_RUN_ID_PREFIX = 'dry-run:';
/**
 * The session id a dry run uses for a Congress with no session row yet (nothing is written under
 * it). The nil UUID rather than a prefixed sentinel: the reader filters uuid `session_id` columns
 * with it, where a non-UUID string fails (22P02) and the nil UUID simply matches no row. The same
 * value as M1-05's dry-run session id.
 */
export const DRY_RUN_SESSION_ID = '00000000-0000-0000-0000-000000000000' as const;

const INSERTED = { outcome: 'inserted', removed: 0, restored: 0 } as const;
const UPDATED = { outcome: 'updated', removed: 0, restored: 0 } as const;

/** Creates the dry-run writer; it only reads `db`. */
export function createDryRunFederalWriter(db: Database): FederalWriter {
  const writer: FederalWriter = {
    ensureCongressSession: async (congress) =>
      (await findLegislativeSessionId(db, 'federal', String(congress))) ?? DRY_RUN_SESSION_ID,
    loadMember: async (member) => {
      const [stored] = await db
        .select()
        .from(legislators)
        .where(
          and(eq(legislators.source, 'congress_gov'), eq(legislators.sourceId, member.bioguideId)),
        );
      if (stored === undefined) {
        return { ...INSERTED, legislatorId: `${DRY_RUN_ID_PREFIX}legislator:${member.bioguideId}` };
      }
      const identifiers = await db
        .select({ scheme: legislatorIdentifiers.scheme, value: legislatorIdentifiers.value })
        .from(legislatorIdentifiers)
        .where(eq(legislatorIdentifiers.legislatorId, stored.id));
      const storedTerms = await db
        .select({
          startOn: terms.startOn,
          endOn: terms.endOn,
          party: terms.party,
          chamber: terms.chamber,
        })
        .from(terms)
        .where(
          and(
            eq(terms.legislatorId, stored.id),
            eq(terms.sourceRef, congressTermSourceRef(member.congress)),
            notRemoved(terms),
          ),
        );
      const identifiersEqual = member.identifiers.every((identifier) =>
        identifiers.some(
          (row) => row.scheme === identifier.scheme && row.value === identifier.value,
        ),
      );
      const termsEqual =
        storedTerms.length === member.terms.length &&
        member.terms.every((term) =>
          storedTerms.some(
            (row) =>
              row.startOn === term.startOn &&
              row.endOn === term.endOn &&
              row.party === term.party &&
              row.chamber === term.chamber,
          ),
        );
      const unchanged =
        isStoredRowEqual(stored, member.legislator, LEGISLATOR_MANAGED_COLUMNS) &&
        identifiersEqual &&
        termsEqual;
      return { ...(unchanged ? UNCHANGED_LOAD : UPDATED), legislatorId: stored.id };
    },
    deactivateMissingMembers: async ({ presentBioguideIds }) => {
      const present = [...presentBioguideIds];
      const openTerms = db
        .select({ legislatorId: terms.legislatorId })
        .from(terms)
        .where(
          and(isNull(terms.endOn), notRemoved(terms), sql`${terms.sourceRef} like 'congress:%'`),
        );
      const absent = await db
        .select({ id: legislators.id })
        .from(legislators)
        .where(
          and(
            eq(legislators.source, 'congress_gov'),
            present.length === 0 ? undefined : sql`not (${inArray(legislators.sourceId, present)})`,
            sql`(${legislators.isActive} or ${legislators.id} in ${openTerms})`,
          ),
        );
      return { deactivatedCount: absent.length, approximatedDepartures: [] };
    },
    loadPartialBill: (record, stored) => {
      if (stored === undefined) {
        return Promise.resolve(INSERTED);
      }
      return Promise.resolve(isPartialBillUnchanged(stored, record) ? UNCHANGED_LOAD : UPDATED);
    },
    loadHydratedBill: (_record, stored) =>
      Promise.resolve(stored === undefined ? INSERTED : UPDATED),
    touchBillDetailFetchedAt: () => Promise.resolve(),
    loadVote: async (vote, stored) => {
      const reference = vote.billReference;
      const billExists =
        reference === null
          ? true
          : (
              await db
                .select({ id: bills.id })
                .from(bills)
                .where(
                  and(
                    eq(bills.source, 'congress_gov'),
                    eq(bills.sourceId, reference.partialBill.sourceId),
                  ),
                )
            ).length > 0;
      return { ...(stored === undefined ? INSERTED : UPDATED), createdBill: !billExists };
    },
  };
  return Object.freeze(writer);
}
