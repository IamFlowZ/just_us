/**
 * Acceptance tests for `runMembersStep` (AC1), independent of the implementer's own tests. Two
 * scenarios the design calls out explicitly but the existing suite does not exercise:
 *   - "one row per congress, chained on re-election": a member who already has an open prior-congress
 *     term gets a new row for the current congress, and the old row is closed (not removed) the day
 *     before the new one starts;
 *   - a soft-delete round trip for `terms`: a source correction that changes a member's district (a
 *     stand-in for "drops out"), followed by the original district reappearing (a stand-in for
 *     "returns"), restores the original row in place rather than creating a duplicate.
 */
import { districts, ingestRuns, legislators, terms } from '@just-us/db';
import type { HttpResponseMeta } from '@just-us/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { CongressGovClient } from '../congress-gov/congress-gov-client.js';
import { memberUrl } from '../congress-gov/congress-gov-urls.js';
import { type MemberDetail, memberDetailSchema } from '../congress-gov/schemas/members.js';
import { seedReferenceData } from '../testing/federal-database.js';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { runMembersStep } from './members-step.js';

const database = useIsolatedTestDatabase();
const BAIRD = 'B001307'; // Indiana House member, real recorded fixture

async function realBairdDetail(): Promise<MemberDetail> {
  const detail = await readJsonFixture(memberUrl(BAIRD), memberDetailSchema);
  return detail.value.member;
}

/** A copy of `detail` whose 119th-Congress Indiana House term uses a different district number. */
function withMutatedDistrict(detail: MemberDetail, newDistrict: number): MemberDetail {
  return {
    ...detail,
    terms: detail.terms.map((term) =>
      term.congress === 119 &&
      term.stateCode === 'IN' &&
      term.chamber === 'House of Representatives'
        ? { ...term, district: newDistrict }
        : term,
    ),
  };
}

async function currentTermRow(legislatorId: string) {
  const [row] = await database.db
    .select({
      id: terms.id,
      districtCode: districts.code,
      removedAt: terms.removedAt,
      endOn: terms.endOn,
    })
    .from(terms)
    .innerJoin(districts, eq(districts.id, terms.districtId))
    .where(
      and(
        eq(terms.legislatorId, legislatorId),
        eq(terms.sourceRef, 'congress:119'),
        isNull(terms.removedAt),
      ),
    );
  return row;
}

describe('runMembersStep: one row per congress, chained on re-election', () => {
  it('closes a seeded open congress:118 term the day before the new congress:119 term starts, without removing it', async () => {
    await seedReferenceData(database.db);
    const bairdDetail = await realBairdDetail();
    const bairdTerm119 = bairdDetail.terms.find(
      (term) => term.congress === 119 && term.stateCode === 'IN',
    );
    if (bairdTerm119?.district === null || bairdTerm119?.district === undefined) {
      throw new Error('fixture invariant: Baird has no numbered 119th-Congress House district');
    }
    const [priorDistrict] = await database.db
      .select({ id: districts.id })
      .from(districts)
      .where(eq(districts.code, `IN-CD-${String(bairdTerm119.district).padStart(2, '0')}`));
    const [seededLegislator] = await database.db
      .insert(legislators)
      .values({
        level: 'federal',
        source: 'congress_gov',
        sourceId: BAIRD,
        slug: 'jim-baird',
        displayName: 'Jim Baird',
        isActive: true,
      })
      .returning({ id: legislators.id });
    const legislatorId = seededLegislator?.id ?? '';
    await database.db.insert(terms).values({
      legislatorId,
      districtId: priorDistrict?.id ?? '',
      chamber: 'house',
      startOn: '2023-01-03',
      endOn: null,
      sourceRef: 'congress:118',
    });

    await runMembersStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'members' }),
    );

    const newTerm = await currentTermRow(legislatorId);
    expect(newTerm).toMatchObject({
      districtCode: `IN-CD-${String(bairdTerm119.district).padStart(2, '0')}`,
      removedAt: null,
    });
    const [oldTerm] = await database.db
      .select({ endOn: terms.endOn, removedAt: terms.removedAt })
      .from(terms)
      .where(and(eq(terms.legislatorId, legislatorId), eq(terms.sourceRef, 'congress:118')));
    // Chained closed, not removed: closing a term via end_on is explicitly not a removal.
    expect(oldTerm).toEqual({ endOn: '2025-01-02', removedAt: null });
  });
});

describe('runMembersStep: soft-delete round trip for terms', () => {
  it('marks the old district row removed on a source correction, then restores it in place when the correction reverts', async () => {
    await seedReferenceData(database.db);
    const real = await realBairdDetail();
    const bairdTerm119 = real.terms.find(
      (term) => term.congress === 119 && term.stateCode === 'IN',
    );
    const realDistrict = bairdTerm119?.district;
    if (realDistrict === null || realDistrict === undefined) {
      throw new Error('fixture invariant: Baird has no numbered 119th-Congress House district');
    }
    const otherDistrict = (realDistrict % 9) + 1; // guaranteed different, still 1..9

    // Run 1: the real, unmutated fixture.
    const first = createFederalHarness(database.db);
    await runMembersStep(first.deps, federalOptions({ only: 'members' }));
    const [legislator] = await database.db
      .select({ id: legislators.id })
      .from(legislators)
      .where(eq(legislators.sourceId, BAIRD));
    const legislatorId = legislator?.id ?? '';
    const original = await currentTermRow(legislatorId);
    expect(original?.districtCode).toBe(`IN-CD-${String(realDistrict).padStart(2, '0')}`);

    // Run 2: a "source correction" moves Baird to a different district (a stand-in for the row
    // vanishing from his set, the way a member genuinely dropping out of a seat would).
    // `getMember`'s meta is never read by the members step, so a dummy one is enough here.
    const dummyMeta: HttpResponseMeta = {
      endpoint: 'GET https://api.congress.gov/v3/member/B001307',
      status: 200,
      headers: {},
      fetchedAt: '2026-09-26T12:00:00.000Z',
      bodySha256: null,
      bodyBytes: 0,
      attempts: 1,
      totalDurationMs: 0,
    };
    const mutated = withMutatedDistrict(real, otherDistrict);
    const corrected = createFederalHarness(database.db);
    const congressGovWithCorrection: CongressGovClient = {
      ...corrected.deps.congressGov,
      getMember: (id: string) =>
        id === BAIRD
          ? Promise.resolve({ value: mutated, meta: dummyMeta })
          : corrected.deps.congressGov.getMember(id),
    };
    await runMembersStep(
      { ...corrected.deps, congressGov: congressGovWithCorrection },
      federalOptions({ only: 'members' }),
    );
    const [removedOriginal] = await database.db
      .select({ removedAt: terms.removedAt })
      .from(terms)
      .innerJoin(districts, eq(districts.id, terms.districtId))
      .where(
        and(
          eq(terms.legislatorId, legislatorId),
          eq(terms.sourceRef, 'congress:119'),
          eq(districts.code, `IN-CD-${String(realDistrict).padStart(2, '0')}`),
        ),
      );
    expect(removedOriginal?.removedAt).not.toBeNull();
    const afterCorrection = await currentTermRow(legislatorId);
    expect(afterCorrection?.districtCode).toBe(`IN-CD-${String(otherDistrict).padStart(2, '0')}`);

    // Run 3: the correction reverts (Baird "returns" to his real district) — the original row is
    // restored in place (same id), not re-created.
    await runMembersStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'members' }),
    );
    const restored = await currentTermRow(legislatorId);
    expect(restored).toMatchObject({
      id: original?.id,
      districtCode: original?.districtCode,
      removedAt: null,
    });
    const [nowRemovedOther] = await database.db
      .select({ removedAt: terms.removedAt })
      .from(terms)
      .innerJoin(districts, eq(districts.id, terms.districtId))
      .where(
        and(
          eq(terms.legislatorId, legislatorId),
          eq(terms.sourceRef, 'congress:119'),
          eq(districts.code, `IN-CD-${String(otherDistrict).padStart(2, '0')}`),
        ),
      );
    expect(nowRemovedOther?.removedAt).not.toBeNull();

    const runs = await database.db.select({ status: ingestRuns.status }).from(ingestRuns);
    expect(runs.every((run) => run.status === 'succeeded')).toBe(true);
  });
});
