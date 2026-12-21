/**
 * M2-17: what the term-history planner compares against: every Open States legislator (active or
 * not) with their live terms of OPENSTATES_TERM_SOURCE_REF and each term's district code.
 */
import { type DatabaseExecutor, districts, legislators, notRemoved, terms } from '@just-us/db';
import { and, asc, eq } from 'drizzle-orm';
import type { StoredIndianaTerm, TermHistorySubject } from '../map/plan-term-history.js';
import { OPENSTATES_TERM_SOURCE_REF } from './load-people.js';

/** The live `openstates:current_role` terms of the legislators named (all Open States legislators when omitted). */
async function readStoredTerms(
  executor: DatabaseExecutor,
  legislatorId?: string,
): Promise<readonly (StoredIndianaTerm & { readonly legislatorId: string })[]> {
  return executor
    .select({
      legislatorId: terms.legislatorId,
      termId: terms.id,
      chamber: terms.chamber,
      districtId: terms.districtId,
      districtCode: districts.code,
      party: terms.party,
      startOn: terms.startOn,
      endOn: terms.endOn,
      startSource: terms.startSource,
      endSource: terms.endSource,
    })
    .from(terms)
    .innerJoin(legislators, eq(legislators.id, terms.legislatorId))
    .innerJoin(districts, eq(districts.id, terms.districtId))
    .where(
      and(
        eq(legislators.source, 'openstates'),
        eq(terms.sourceRef, OPENSTATES_TERM_SOURCE_REF),
        notRemoved(terms),
        legislatorId === undefined ? undefined : eq(terms.legislatorId, legislatorId),
      ),
    )
    .orderBy(asc(terms.legislatorId), asc(terms.startOn), asc(terms.id));
}

function withoutLegislatorId(
  term: StoredIndianaTerm & { readonly legislatorId: string },
): StoredIndianaTerm {
  const { legislatorId: _legislatorId, ...stored } = term;
  return stored;
}

/** One legislator's live source terms, in (start_on, id) order: the loader's drift check. */
export async function readStoredIndianaTerms(
  executor: DatabaseExecutor,
  legislatorId: string,
): Promise<readonly StoredIndianaTerm[]> {
  return (await readStoredTerms(executor, legislatorId)).map(withoutLegislatorId);
}

/** Every Open States legislator (active or not) with live terms whose source_ref is OPENSTATES_TERM_SOURCE_REF, by slug. */
export async function readTermHistorySubjects(
  executor: DatabaseExecutor,
): Promise<readonly TermHistorySubject[]> {
  const people = await executor
    .select({
      legislatorId: legislators.id,
      personId: legislators.sourceId,
      slug: legislators.slug,
      isActive: legislators.isActive,
    })
    .from(legislators)
    .where(eq(legislators.source, 'openstates'))
    .orderBy(asc(legislators.slug));
  const termsByLegislator = new Map<string, StoredIndianaTerm[]>();
  for (const term of await readStoredTerms(executor)) {
    termsByLegislator.set(term.legislatorId, [
      ...(termsByLegislator.get(term.legislatorId) ?? []),
      withoutLegislatorId(term),
    ]);
  }
  return people.map((person) => ({
    ...person,
    terms: termsByLegislator.get(person.legislatorId) ?? [],
  }));
}
