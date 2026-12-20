/**
 * One member per transaction: the legislator (sticky slug), its bioguide identifier, and its terms
 * for the congress (set-replaced within that congress with soft deletes, then chained).
 */
import {
  type DatabaseExecutor,
  districts,
  legislatorIdentifiers,
  legislators,
  markRowsRemoved,
  notRemoved,
  terms,
  upsertByNaturalKey,
  upsertBySourceKey,
  withTransaction,
} from '@just-us/db';
import { and, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { SourceDataError } from '../../common/errors.js';
import {
  congressFromTermSourceRef,
  congressLastDay,
  congressTermSourceRef,
  dayBefore,
  districtCycleForCongress,
} from '../calendar.js';
import type { MappedMember } from '../mappers/member-mapper.js';
import { resolveLegislatorSlug } from '../slug.js';
import type { LoadResult } from './load-result.js';

/** What the member step writes to `legislators` (the slug is set on insert only: URLs are permanent). */
export const LEGISLATOR_MANAGED_COLUMNS = [
  'level',
  'displayName',
  'givenName',
  'familyName',
  'party',
  'imageUrl',
  'websiteUrl',
  'isActive',
  'sourceUrl',
  'sourceUpdatedAt',
  'raw',
] as const;
/** What the member step owns on a term. */
export const TERM_MANAGED_COLUMNS = ['chamber', 'party', 'endOn', 'sourceRef'] as const;
/** Terms written from Congress.gov carry 'congress:N'. */
const CONGRESS_TERM_REF_PATTERN = 'congress:%';

/** A loaded member. */
export interface LoadedMember extends LoadResult {
  readonly legislatorId: string;
}

/** Legislators deactivated because they left the current list. */
export interface MemberDeactivation {
  readonly deactivatedCount: number;
  /** bioguide ids whose open terms were closed mid-congress at the detection date (an approximation). */
  readonly approximatedDepartures: readonly string[];
}

async function resolveSlugForInsert(
  executor: DatabaseExecutor,
  member: MappedMember,
): Promise<string> {
  const candidates = [
    member.slugCandidate,
    `${member.slugCandidate}-${member.bioguideId.toLowerCase()}`,
  ];
  const taken = await executor
    .select({ slug: legislators.slug })
    .from(legislators)
    .where(inArray(legislators.slug, candidates));
  return resolveLegislatorSlug({
    candidate: member.slugCandidate,
    bioguideId: member.bioguideId,
    existingSlug: undefined,
    takenByOthers: new Set(taken.map((row) => row.slug)),
  });
}

async function assertIdentifiersFree(
  executor: DatabaseExecutor,
  legislatorId: string,
  member: MappedMember,
): Promise<void> {
  for (const identifier of member.identifiers) {
    const [holder] = await executor
      .select({ legislatorId: legislatorIdentifiers.legislatorId })
      .from(legislatorIdentifiers)
      .where(
        and(
          eq(legislatorIdentifiers.scheme, identifier.scheme),
          eq(legislatorIdentifiers.value, identifier.value),
          ne(legislatorIdentifiers.legislatorId, legislatorId),
        ),
      );
    if (holder !== undefined) {
      throw new SourceDataError({
        source: 'congress.gov',
        entity: 'member',
        key: member.bioguideId,
        problem: `${identifier.scheme} identifier ${identifier.value} already belongs to legislator ${holder.legislatorId} (this legislator is ${legislatorId})`,
      });
    }
  }
}

async function districtIdsByCode(
  executor: DatabaseExecutor,
  member: MappedMember,
): Promise<ReadonlyMap<string, string>> {
  const cycle = districtCycleForCongress(member.congress);
  const codes = [...new Set(member.terms.map((term) => term.districtCode))];
  const rows =
    cycle === undefined
      ? []
      : await executor
          .select({ id: districts.id, code: districts.code })
          .from(districts)
          .where(and(eq(districts.cycle, cycle), inArray(districts.code, codes)));
  const byCode = new Map(rows.map((row) => [row.code, row.id]));
  const missing = codes.filter((code) => !byCode.has(code));
  if (missing.length > 0) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'member',
      key: member.bioguideId,
      problem: `no district row for ${missing.join(', ')} in cycle ${cycle ?? '(none for this congress)'}; run \`just db-seed\``,
    });
  }
  return byCode;
}

/**
 * Loads one member in one transaction:
 * 1. legislator upsert (the slug is resolved only for a new row; an existing slug is never managed);
 * 2. the bioguide identifier on (legislator_id, scheme), managed `value`; a value held by another
 *    legislator fails this member and names both;
 * 3. this congress's terms: live 'congress:N' terms not in the mapped set are marked removed, the
 *    mapped ones upserted on (legislator_id, district_id, start_on) (a removed one is restored), and
 *    earlier congresses' open terms are chained closed the day before the new term starts.
 * Only changed rows are written, so a re-run leaves `updated_at` alone.
 */
export async function loadMember(
  executor: DatabaseExecutor,
  member: MappedMember,
): Promise<LoadedMember> {
  return withTransaction(executor, async (transaction) => {
    const [existing] = await transaction
      .select({ id: legislators.id, slug: legislators.slug })
      .from(legislators)
      .where(
        and(eq(legislators.source, 'congress_gov'), eq(legislators.sourceId, member.bioguideId)),
      );
    const slug = existing?.slug ?? (await resolveSlugForInsert(transaction, member));
    const [legislator] = await upsertBySourceKey(
      transaction,
      legislators,
      [{ ...member.legislator, slug }],
      {
        managedColumns: LEGISLATOR_MANAGED_COLUMNS,
      },
    );
    if (legislator === undefined) {
      throw new Error(`legislator upsert for ${member.bioguideId} returned no row`);
    }
    const legislatorId = legislator.id;

    await assertIdentifiersFree(transaction, legislatorId, member);
    const identifierCounts = await upsertByNaturalKey(
      transaction,
      legislatorIdentifiers,
      member.identifiers.map((identifier) => ({
        legislatorId,
        scheme: identifier.scheme,
        value: identifier.value,
      })),
      {
        conflictTarget: [legislatorIdentifiers.legislatorId, legislatorIdentifiers.scheme],
        managedColumns: ['value'],
      },
    );

    const districtIds = await districtIdsByCode(transaction, member);
    const sourceRef = congressTermSourceRef(member.congress);
    const termRows = member.terms.map((term) => {
      const districtId = districtIds.get(term.districtCode);
      if (districtId === undefined) {
        throw new Error(`district ${term.districtCode} resolved but missing`);
      }
      return {
        legislatorId,
        districtId,
        chamber: term.chamber,
        party: term.party,
        startOn: term.startOn,
        endOn: term.endOn,
        sourceRef: term.sourceRef,
      };
    });
    const liveTerms = await transaction
      .select({ id: terms.id, districtId: terms.districtId, startOn: terms.startOn })
      .from(terms)
      .where(
        and(
          eq(terms.legislatorId, legislatorId),
          eq(terms.sourceRef, sourceRef),
          notRemoved(terms),
        ),
      );
    const keepIds = liveTerms
      .filter((stored) =>
        termRows.some(
          (row) => row.districtId === stored.districtId && row.startOn === stored.startOn,
        ),
      )
      .map((stored) => stored.id);
    const { removedKeys } = await markRowsRemoved(transaction, {
      table: terms,
      scope: [
        { column: terms.legislatorId, value: legislatorId },
        { column: terms.sourceRef, value: sourceRef },
      ],
      keyColumn: terms.id,
      keepKeys: keepIds,
    });
    const termCounts = await upsertByNaturalKey(transaction, terms, termRows, {
      conflictTarget: [terms.legislatorId, terms.districtId, terms.startOn],
      managedColumns: TERM_MANAGED_COLUMNS,
    });

    let chainClosed = 0;
    for (const row of termRows) {
      const closed = await transaction
        .update(terms)
        .set({ endOn: dayBefore(row.startOn), updatedAt: sql`now()` })
        .where(
          and(
            eq(terms.legislatorId, legislatorId),
            sql`${terms.sourceRef} like ${CONGRESS_TERM_REF_PATTERN}`,
            ne(terms.sourceRef, sourceRef),
            lt(terms.startOn, row.startOn),
            isNull(terms.endOn),
            notRemoved(terms),
          ),
        )
        .returning({ id: terms.id });
      chainClosed += closed.length;
    }

    const childChanged =
      identifierCounts.inserted + identifierCounts.updated + identifierCounts.restored > 0 ||
      termCounts.inserted + termCounts.updated + termCounts.restored > 0 ||
      removedKeys.length > 0 ||
      chainClosed > 0;
    const outcome =
      legislator.outcome === 'unchanged' && childChanged ? 'updated' : legislator.outcome;
    return {
      outcome,
      legislatorId,
      removed: removedKeys.length,
      restored: termCounts.restored + identifierCounts.restored,
    };
  });
}

/**
 * Federal legislators absent from the current list (a retiree after a new congress convenes, a
 * resignation, a death) become inactive, and each open Congress.gov term closes at
 * min(dayBefore(detectedOn), the last day of its congress). A later listing reverses both.
 */
export async function deactivateMissingMembers(
  executor: DatabaseExecutor,
  input: { readonly presentBioguideIds: ReadonlySet<string>; readonly detectedOn: string },
): Promise<MemberDeactivation> {
  return withTransaction(executor, async (transaction) => {
    const present = [...input.presentBioguideIds];
    const openTerms = transaction
      .select({ legislatorId: terms.legislatorId })
      .from(terms)
      .where(
        and(
          isNull(terms.endOn),
          notRemoved(terms),
          sql`${terms.sourceRef} like ${CONGRESS_TERM_REF_PATTERN}`,
        ),
      );
    const absent = await transaction
      .select({ id: legislators.id, bioguideId: legislators.sourceId })
      .from(legislators)
      .where(
        and(
          eq(legislators.source, 'congress_gov'),
          present.length === 0 ? undefined : sql`not (${inArray(legislators.sourceId, present)})`,
          sql`(${legislators.isActive} or ${legislators.id} in ${openTerms})`,
        ),
      );
    if (absent.length === 0) {
      return { deactivatedCount: 0, approximatedDepartures: [] };
    }
    const absentIds = absent.map((row) => row.id);
    await transaction
      .update(legislators)
      .set({ isActive: false, updatedAt: sql`now()` })
      .where(and(inArray(legislators.id, absentIds), eq(legislators.isActive, true)));
    const toClose = await transaction
      .select({ id: terms.id, legislatorId: terms.legislatorId, sourceRef: terms.sourceRef })
      .from(terms)
      .where(
        and(
          inArray(terms.legislatorId, absentIds),
          isNull(terms.endOn),
          notRemoved(terms),
          sql`${terms.sourceRef} like ${CONGRESS_TERM_REF_PATTERN}`,
        ),
      );
    const detectedBefore = dayBefore(input.detectedOn);
    const approximated = new Set<string>();
    for (const term of toClose) {
      const congress = congressFromTermSourceRef(term.sourceRef);
      const lastDay = congress === undefined ? detectedBefore : congressLastDay(congress);
      const endOn = detectedBefore < lastDay ? detectedBefore : lastDay;
      if (endOn === detectedBefore && detectedBefore !== lastDay) {
        const bioguideId = absent.find((row) => row.id === term.legislatorId)?.bioguideId;
        if (bioguideId !== undefined) {
          approximated.add(bioguideId);
        }
      }
      await transaction
        .update(terms)
        .set({ endOn, updatedAt: sql`now()` })
        .where(eq(terms.id, term.id));
    }
    return {
      deactivatedCount: absent.length,
      approximatedDepartures: [...approximated].toSorted(),
    };
  });
}
