/**
 * M2-17 §4.4: one legislator's term-history write, against the test database.
 */
import { legislators, seedAll, terms } from '@just-us/db';
import {
  expectConstraintViolation,
  findDistrictId,
  insertTestLegislator,
  insertTestTerm,
  POSTGRES_ERROR_CODES,
  useTestDatabase,
} from '@just-us/db/testing';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mapPublishedRoles } from '../map/map-published-roles.js';
import { parsePersonFile } from '../map/parse-person-file.js';
import { type PersonTermPlan, planPersonTermHistory } from '../map/plan-term-history.js';
import { fixtureFileRef, recordedPersonText } from '../test-support/people-repo-fixtures.js';
import { seedTermHistoryPeople } from '../test-support/term-history-seed.js';
import { loadPersonTermHistory } from './load-term-history.js';
import { readTermHistorySubjects } from './read-term-history-subjects.js';

describe('loadPersonTermHistory', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
    await seedTermHistoryPeople(database.db);
  });

  async function plannedFor(
    slug: string,
    fixture: 'genda' | 'davis',
  ): Promise<Extract<PersonTermPlan, { kind: 'planned' }>> {
    const subject = (await readTermHistorySubjects(database.db)).find((row) => row.slug === slug);
    if (subject === undefined) {
      throw new Error(`no subject ${slug}`);
    }
    const parsed = parsePersonFile(fixtureFileRef(fixture), recordedPersonText(fixture));
    if (parsed.kind !== 'parsed') {
      throw new Error('fixture parses');
    }
    const plan = planPersonTermHistory(subject, mapPublishedRoles(parsed.person));
    if (plan.kind !== 'planned') {
      throw new Error('plan has no conflict');
    }
    return plan;
  }

  async function legislatorIdOf(slug: string): Promise<string> {
    const [row] = await database.db
      .select({ id: legislators.id })
      .from(legislators)
      .where(eq(legislators.slug, slug));
    if (row === undefined) {
      throw new Error(`no legislator ${slug}`);
    }
    return row.id;
  }

  async function allTerms() {
    return database.db
      .select({
        id: terms.id,
        legislatorId: terms.legislatorId,
        startOn: terms.startOn,
        sourceRef: terms.sourceRef,
        startSource: terms.startSource,
        removedAt: terms.removedAt,
        updatedAt: terms.updatedAt,
      })
      .from(terms)
      .orderBy(asc(terms.id));
  }

  it('removes only the re-dated row of this legislator and source; another writer’s term of the same legislator is untouched', async () => {
    const gendaId = await legislatorIdOf('mark-genda');
    // A term of another source_ref on the same legislator (as a federal writer would own).
    await insertTestTerm(database.db, {
      legislatorId: gendaId,
      districtId: await findDistrictId(database.db, 'IN-HD-40'),
      chamber: 'house',
      startOn: '2010-01-01',
      endOn: '2012-01-01',
    });
    // A federal member's term.
    const federalId = await insertTestLegislator(database.db, {
      slug: 'federal-member',
      displayName: 'Federal Member',
      level: 'federal',
      source: 'congress_gov',
      sourceId: 'F000001',
    });
    await database.db.insert(terms).values({
      legislatorId: federalId,
      districtId: await findDistrictId(database.db, 'IN-CD-04'),
      chamber: 'house',
      startOn: '2025-01-03',
      sourceRef: 'congress:119',
    });
    const plan = await plannedFor('mark-genda', 'genda');
    const before = await allTerms();

    expect(await loadPersonTermHistory(database.db, plan)).toEqual({
      removed: 1,
      inserted: 1,
      updated: 0,
      restored: 0,
    });
    const after = await allTerms();
    const changedIds = new Set(
      after
        .filter(
          (row) => JSON.stringify(row) !== JSON.stringify(before.find((old) => old.id === row.id)),
        )
        .map((row) => row.id),
    );
    // The derived Genda row (removed) and the new published row are the only differences.
    expect(changedIds.size).toBe(2);
    const live = after
      .filter((row) => row.legislatorId === gendaId && row.removedAt === null)
      .toSorted((left, right) => (left.startOn < right.startOn ? -1 : 1));
    expect(live.map((row) => [row.startOn, row.sourceRef, row.startSource])).toEqual([
      ['2010-01-01', 'test', 'derived'],
      ['2022-11-09', 'openstates:current_role', 'published'],
    ]);
  });

  it('an update keeps the row id (Davis confirmed)', async () => {
    const plan = await plannedFor('michelle-davis', 'davis');
    const senate = plan.terms.find((term) => term.stored.chamber === 'senate');
    expect(await loadPersonTermHistory(database.db, plan)).toEqual({
      removed: 0,
      inserted: 0,
      updated: 1,
      restored: 0,
    });
    const [row] = await database.db
      .select({ startSource: terms.startSource, removedAt: terms.removedAt })
      .from(terms)
      .where(eq(terms.id, senate?.stored.termId ?? ''));
    expect(row).toEqual({ startSource: 'published', removedAt: null });
  });

  it('throws when the stored terms changed since the plan, writing nothing', async () => {
    const plan = await plannedFor('mark-genda', 'genda');
    const [gendaTerm] = plan.subject.terms;
    await database.db
      .update(terms)
      .set({ party: 'Independent', endOn: '2026-12-01' })
      .where(eq(terms.id, gendaTerm?.termId ?? ''));
    const before = await allTerms();
    await expect(loadPersonTermHistory(database.db, plan)).rejects.toThrow(
      /changed between plan and write/,
    );
    expect(await allTerms()).toEqual(before);
  });

  it('refuses a plan that writes nothing', async () => {
    const plan = await plannedFor('mark-genda', 'genda');
    await expect(
      loadPersonTermHistory(database.db, {
        ...plan,
        terms: plan.terms.map((term) => ({ ...term, write: 'none' as const })),
      }),
    ).rejects.toThrow(/writes nothing/);
  });

  it('the check constraint refuses an open term with a published end', async () => {
    const [open] = await database.db
      .select({ id: terms.id })
      .from(terms)
      .where(eq(terms.legislatorId, await legislatorIdOf('mark-genda')));
    const violation = await expectConstraintViolation(
      database.db
        .update(terms)
        .set({ endSource: 'published' })
        .where(eq(terms.id, open?.id ?? '')),
      'terms_open_end_derived',
    );
    expect(violation.code).toBe(POSTGRES_ERROR_CODES.checkViolation);
  });
});
