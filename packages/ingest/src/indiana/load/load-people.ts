/**
 * Loads legislators with identifiers and reconciles their terms (design §3.10, §4.2): the roster in
 * one transaction of batched statements, then the deactivation sweep in another. Legislators are
 * never deleted: people missing from a complete roster are marked inactive and their open terms
 * closed.
 */
import {
  type DatabaseExecutor,
  districts,
  INDIANA_DISTRICT_CYCLE,
  legislatorIdentifiers,
  legislators,
  notRemoved,
  terms,
  type UpsertOutcome,
  upsertByNaturalKey,
  upsertBySourceKey,
  withTransaction,
} from '@just-us/db';
import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { throwIfRunLockLost } from '../../common/run-lock-signal.js';
import type { LegislatorDraft, PersonMappingMode } from '../map/map-person.js';
import {
  type DerivedTermDate,
  deriveTermEnd,
  type ObservationWindow,
  TERM_DATE_BASES,
  type TermDateBasis,
} from '../map/term-dates.js';
import { type ObservedSeat, planTermReconciliation } from '../map/term-reconciliation.js';

/** `terms.source_ref` of seats derived from Open States `current_role`. */
export const OPENSTATES_TERM_SOURCE_REF = 'openstates:current_role';

/** What one people load gets. */
export interface PeopleLoadInput {
  readonly drafts: readonly LegislatorDraft[];
  /** From assignLegislatorSlugs. */
  readonly slugs: ReadonlyMap<string, string>;
  readonly window: ObservationWindow;
  /** 'referenced' (hydrated former members) never touches `is_active`. */
  readonly mode: PersonMappingMode;
  /** True only for a complete current roster (§4.2 step 2). */
  readonly deactivateMissing: boolean;
  /**
   * M1-16: the run lock's signal. Checked between the roster transaction and the deactivation
   * sweep, so a run that lost its lock never deactivates anyone.
   */
  readonly lockLost?: AbortSignal | undefined;
}

/** Terms per date basis. */
export type TermCountsByBasis = { readonly [Basis in TermDateBasis]: number };

/** What a people load did. */
export interface PeopleLoadOutcome {
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly restored: number;
  readonly termsOpened: TermCountsByBasis;
  readonly termsClosed: TermCountsByBasis;
  readonly termsUnchanged: number;
  readonly termsRestored: number;
  readonly deactivated: number;
  readonly seatsUnresolved: number;
}

/** Legislator columns every people load owns; `isActive` only for the current roster. */
const COMMON_LEGISLATOR_COLUMNS = [
  'level',
  'displayName',
  'givenName',
  'familyName',
  'party',
  'imageUrl',
  'websiteUrl',
  'email',
  'sourceUrl',
  'sourceUpdatedAt',
  'raw',
] as const;
const CURRENT_LEGISLATOR_COLUMNS = [...COMMON_LEGISLATOR_COLUMNS, 'isActive'] as const;

function countByBasis(dates: readonly DerivedTermDate[]): TermCountsByBasis {
  return Object.fromEntries(
    TERM_DATE_BASES.map((basis) => [basis, dates.filter((date) => date.basis === basis).length]),
  ) as Record<TermDateBasis, number>;
}

/** `code → id` of the Indiana state districts of the current cycle. */
export async function readStateDistrictIds(
  executor: DatabaseExecutor,
): Promise<ReadonlyMap<string, string>> {
  const rows = await executor
    .select({ id: districts.id, code: districts.code })
    .from(districts)
    .where(and(eq(districts.level, 'state'), eq(districts.cycle, INDIANA_DISTRICT_CYCLE)));
  return new Map(rows.map((row) => [row.code, row.id]));
}

/** `(source_id → slug)` of Open States legislators and every slug in use (federal included). */
export async function readLegislatorSlugs(executor: DatabaseExecutor): Promise<{
  readonly existingSlugBySourceId: ReadonlyMap<string, string>;
  readonly takenSlugs: ReadonlySet<string>;
}> {
  const rows = await executor
    .select({ source: legislators.source, sourceId: legislators.sourceId, slug: legislators.slug })
    .from(legislators);
  return {
    existingSlugBySourceId: new Map(
      rows.filter((row) => row.source === 'openstates').map((row) => [row.sourceId, row.slug]),
    ),
    takenSlugs: new Set(rows.map((row) => row.slug)),
  };
}

async function closeTerms(
  transaction: DatabaseExecutor,
  closes: readonly { readonly termId: string; readonly end: DerivedTermDate }[],
): Promise<readonly DerivedTermDate[]> {
  const closed: DerivedTermDate[] = [];
  for (const close of closes) {
    const updated = await transaction
      .update(terms)
      .set({ endOn: close.end.date, updatedAt: sql`now()` })
      .where(and(eq(terms.id, close.termId), isNull(terms.endOn), notRemoved(terms)))
      .returning({ id: terms.id });
    if (updated.length > 0) {
      closed.push(close.end);
    }
  }
  return closed;
}

/**
 * One transaction for the roster: upsertBySourceKey(legislators) (the slug is written on insert
 * only, so public URLs never change), the identifier upsert, then the term plan
 * (planTermReconciliation) against the live open terms: closes, party updates, and opens as one
 * upsert on (legislator, district, start_on), which also reopens and restores a row with that key.
 * Then, only when `deactivateMissing`, one transaction marks every Open States legislator missing
 * from the roster inactive and closes their open terms. Nothing is deleted.
 */
export async function loadPeople(
  executor: DatabaseExecutor,
  input: PeopleLoadInput,
): Promise<PeopleLoadOutcome> {
  const districtIdByCode = await readStateDistrictIds(executor);
  const managedColumns =
    input.mode === 'current' ? CURRENT_LEGISLATOR_COLUMNS : COMMON_LEGISLATOR_COLUMNS;
  const rows = input.drafts.map((draft) => {
    const slug = input.slugs.get(draft.row.sourceId);
    if (slug === undefined) {
      throw new Error(`loadPeople: no slug assigned for ${draft.row.sourceId}`);
    }
    if (draft.seat !== null && !districtIdByCode.has(draft.seat.districtCode)) {
      throw new Error(
        `loadPeople: district ${draft.seat.districtCode} (cycle ${INDIANA_DISTRICT_CYCLE}) is not seeded; run \`just db-seed\``,
      );
    }
    return { ...draft.row, slug };
  });

  const roster = await withTransaction(executor, async (transaction) => {
    const upserted = await upsertBySourceKey(transaction, legislators, rows, { managedColumns });
    const idBySourceId = new Map(upserted.map((row) => [row.sourceId, row.id]));
    const legislatorIdOf = (sourceId: string): string => {
      const id = idBySourceId.get(sourceId);
      if (id === undefined) {
        throw new Error(`loadPeople: no row for ${sourceId}`);
      }
      return id;
    };
    await upsertByNaturalKey(
      transaction,
      legislatorIdentifiers,
      input.drafts.flatMap((draft) =>
        draft.identifiers.map((identifier) => ({
          legislatorId: legislatorIdOf(draft.row.sourceId),
          ...identifier,
        })),
      ),
      {
        conflictTarget: [legislatorIdentifiers.legislatorId, legislatorIdentifiers.scheme],
        managedColumns: ['value'],
      },
    );
    const seats = input.drafts.flatMap((draft): ObservedSeat[] => {
      const districtId =
        draft.seat === null ? undefined : districtIdByCode.get(draft.seat.districtCode);
      return draft.seat === null || districtId === undefined
        ? []
        : [
            {
              legislatorId: legislatorIdOf(draft.row.sourceId),
              districtId,
              chamber: draft.seat.chamber,
              party: draft.row.party,
            },
          ];
    });
    const openTerms =
      seats.length === 0
        ? []
        : await transaction
            .select({
              id: terms.id,
              legislatorId: terms.legislatorId,
              districtId: terms.districtId,
              startOn: terms.startOn,
              party: terms.party,
            })
            .from(terms)
            .where(
              and(
                inArray(
                  terms.legislatorId,
                  seats.map((seat) => seat.legislatorId),
                ),
                isNull(terms.endOn),
                notRemoved(terms),
              ),
            );
    const plan = planTermReconciliation(seats, openTerms, input.window);
    const closed = await closeTerms(transaction, plan.closes);
    for (const update of plan.partyUpdates) {
      await transaction
        .update(terms)
        .set({ party: update.party, updatedAt: sql`now()` })
        .where(eq(terms.id, update.termId));
    }
    const opened = await upsertByNaturalKey(
      transaction,
      terms,
      plan.opens.map((open) => ({
        legislatorId: open.legislatorId,
        districtId: open.districtId,
        chamber: open.chamber,
        party: open.party,
        startOn: open.start.date,
        endOn: null,
        sourceRef: OPENSTATES_TERM_SOURCE_REF,
        // M2-17: an open term's end is derived, so a reopened or restored row never keeps a stale
        // published end. start_source is deliberately not managed: an open that meets a published
        // row with the same key keeps 'published'.
        endSource: 'derived' as const,
      })),
      {
        conflictTarget: [terms.legislatorId, terms.districtId, terms.startOn],
        managedColumns: ['chamber', 'party', 'endOn', 'sourceRef', 'endSource'],
      },
    );
    return {
      outcomes: upserted.map((row) => row.outcome),
      plan,
      closed,
      termsRestored: opened.restored,
      seatsUnresolved: input.mode === 'current' ? input.drafts.length - seats.length : 0,
    };
  });

  const sweptClosures: DerivedTermDate[] = [];
  let deactivated = 0;
  if (input.deactivateMissing) {
    throwIfRunLockLost(input.lockLost);
    const rosterIds = input.drafts.map((draft) => draft.row.sourceId);
    await withTransaction(executor, async (transaction) => {
      const missing = await transaction
        .select({ id: legislators.id })
        .from(legislators)
        .where(
          and(
            eq(legislators.source, 'openstates'),
            rosterIds.length === 0 ? undefined : notInArray(legislators.sourceId, rosterIds),
          ),
        );
      const missingIds = missing.map((row) => row.id);
      if (missingIds.length === 0) {
        return;
      }
      const openTerms = await transaction
        .select({ id: terms.id, startOn: terms.startOn })
        .from(terms)
        .where(
          and(inArray(terms.legislatorId, missingIds), isNull(terms.endOn), notRemoved(terms)),
        );
      sweptClosures.push(
        ...(await closeTerms(
          transaction,
          openTerms.map((term) => ({
            termId: term.id,
            end: deriveTermEnd(input.window, term.startOn),
          })),
        )),
      );
      const flipped = await transaction
        .update(legislators)
        .set({ isActive: false, updatedAt: sql`now()` })
        .where(and(inArray(legislators.id, missingIds), eq(legislators.isActive, true)))
        .returning({ id: legislators.id });
      deactivated = flipped.length;
    });
  }

  const countOf = (outcome: UpsertOutcome): number =>
    roster.outcomes.filter((candidate) => candidate === outcome).length;
  return {
    inserted: countOf('inserted'),
    updated: countOf('updated'),
    unchanged: countOf('unchanged'),
    restored: countOf('restored'),
    termsOpened: countByBasis(roster.plan.opens.map((open) => open.start)),
    termsClosed: countByBasis([...roster.closed, ...sweptClosures]),
    termsUnchanged: roster.plan.unchanged,
    termsRestored: roster.termsRestored,
    deactivated,
    seatsUnresolved: roster.seatsUnresolved,
  };
}
