import { districts, legislatorIdentifiers, legislators, notRemoved, terms } from '@just-us/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import { memberUrl } from '../congress-gov/congress-gov-urls.js';
import { type MemberDetail, memberDetailSchema } from '../congress-gov/schemas/members.js';
import { mapMember } from '../mappers/member-mapper.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
  snapshotTable,
} from '../testing/federal-database.js';
import { readJsonFixture } from '../testing/federal-fixtures.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { deactivateMissingMembers, loadMember } from './member-loader.js';

const database = useIsolatedTestDatabase();

async function detailOf(bioguideId: string): Promise<MemberDetail> {
  return (await readJsonFixture(memberUrl(bioguideId), memberDetailSchema)).value.member;
}

describe('loadMember', () => {
  it('loads the 11 members with identifiers and one open 119th term each', async () => {
    await seedReferenceData(database.db);
    const ids = await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
    expect(ids.size).toBe(11);
    expect(await database.db.select().from(legislators)).toHaveLength(11);
    expect(await database.db.select().from(legislatorIdentifiers)).toHaveLength(11);
    const openTerms = await database.db
      .select({
        code: districts.code,
        sourceRef: terms.sourceRef,
        startOn: terms.startOn,
        endOn: terms.endOn,
      })
      .from(terms)
      .innerJoin(districts, eq(districts.id, terms.districtId));
    expect(openTerms).toHaveLength(11);
    expect(new Set(openTerms.map((term) => term.code)).size).toBe(10);
    expect(
      openTerms.every(
        (term) =>
          term.startOn === '2025-01-03' && term.endOn === null && term.sourceRef === 'congress:119',
      ),
    ).toBe(true);
    const [carson] = await database.db
      .select()
      .from(legislators)
      .where(eq(legislators.sourceId, 'C001072'));
    expect(carson).toMatchObject({
      slug: 'andre-carson',
      displayName: 'André Carson',
      party: 'Democratic',
      isActive: true,
    });
  });

  it('writes nothing on a re-run (updated_at included) and reports unchanged', async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
    const before = {
      legislators: await snapshotTable(database.db, legislators),
      identifiers: await snapshotTable(database.db, legislatorIdentifiers),
      terms: await snapshotTable(database.db, terms),
    };
    const outcomes = [];
    for (const bioguideId of DELEGATION_BIOGUIDE_IDS) {
      outcomes.push(
        (
          await loadMember(
            database.db,
            mapMember(await detailOf(bioguideId), { congress: 119, stateCode: 'IN' }),
          )
        ).outcome,
      );
    }
    expect(new Set(outcomes)).toEqual(new Set(['unchanged']));
    expect({
      legislators: await snapshotTable(database.db, legislators),
      identifiers: await snapshotTable(database.db, legislatorIdentifiers),
      terms: await snapshotTable(database.db, terms),
    }).toEqual(before);
  });

  it('keeps an existing slug when the name changes, and suffixes a taken one', async () => {
    await seedReferenceData(database.db);
    await database.db.insert(legislators).values({
      level: 'state',
      source: 'openstates',
      sourceId: 'ocd-person/1',
      slug: 'jim-banks',
      displayName: 'Jim Banks',
    });
    await loadRecordedMembers(database.db, ['B001299']);
    const [banks] = await database.db
      .select()
      .from(legislators)
      .where(eq(legislators.sourceId, 'B001299'));
    expect(banks?.slug).toBe('jim-banks-b001299');
    const detail = await detailOf('B001299');
    await loadMember(
      database.db,
      mapMember({ ...detail, directOrderName: 'James Banks' }, { congress: 119, stateCode: 'IN' }),
    );
    const [renamed] = await database.db
      .select()
      .from(legislators)
      .where(eq(legislators.sourceId, 'B001299'));
    expect(renamed).toMatchObject({ slug: 'jim-banks-b001299', displayName: 'James Banks' });
  });

  it('chains an open term from the previous congress closed the day before the new one', async () => {
    await seedReferenceData(database.db);
    const baird = await detailOf('B001307');
    const [legislator] = await database.db
      .insert(legislators)
      .values({
        level: 'federal',
        source: 'congress_gov',
        sourceId: 'B001307',
        slug: 'james-r-baird',
        displayName: 'James R. Baird',
      })
      .returning({ id: legislators.id });
    const [district] = await database.db
      .select({ id: districts.id })
      .from(districts)
      .where(eq(districts.code, 'IN-CD-04'));
    await database.db.insert(terms).values({
      legislatorId: legislator?.id ?? '',
      districtId: district?.id ?? '',
      chamber: 'house',
      startOn: '2023-01-03',
      endOn: null,
      sourceRef: 'congress:118',
    });
    const loaded = await loadMember(
      database.db,
      mapMember(baird, { congress: 119, stateCode: 'IN' }),
    );
    expect(loaded.outcome).toBe('updated');
    const rows = await database.db
      .select({ sourceRef: terms.sourceRef, endOn: terms.endOn })
      .from(terms)
      .orderBy(terms.startOn);
    expect(rows).toEqual([
      { sourceRef: 'congress:118', endOn: '2025-01-02' },
      { sourceRef: 'congress:119', endOn: null },
    ]);
  });

  it('keeps identifiers of other schemes (M1-05 lis) and terms of other sources', async () => {
    await seedReferenceData(database.db);
    const ids = await loadRecordedMembers(database.db, ['B001299']);
    const legislatorId = ids.get('B001299') ?? '';
    await database.db
      .insert(legislatorIdentifiers)
      .values({ legislatorId, scheme: 'lis', value: 'S436' });
    const [senate] = await database.db
      .select({ id: districts.id })
      .from(districts)
      .where(eq(districts.code, 'IN-US-SEN'));
    await database.db.insert(terms).values({
      legislatorId,
      districtId: senate?.id ?? '',
      chamber: 'senate',
      startOn: '2025-01-04',
      sourceRef: 'congress_legislators',
    });
    await loadMember(
      database.db,
      mapMember(await detailOf('B001299'), { congress: 119, stateCode: 'IN' }),
    );
    expect(
      await database.db
        .select({ scheme: legislatorIdentifiers.scheme })
        .from(legislatorIdentifiers),
    ).toHaveLength(2);
    expect(
      await database.db.select().from(terms).where(eq(terms.sourceRef, 'congress_legislators')),
    ).toHaveLength(1);
  });

  it('marks a corrected term removed and restores it when the source goes back', async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, ['B001307']);
    const baird = await detailOf('B001307');
    const moved = {
      ...baird,
      terms: baird.terms.map((term) => (term.congress === 119 ? { ...term, district: 5 } : term)),
    };
    const corrected = await loadMember(
      database.db,
      mapMember(moved, { congress: 119, stateCode: 'IN' }),
    );
    expect(corrected).toMatchObject({ outcome: 'updated', removed: 1 });
    expect(await database.db.select().from(terms).where(isNotNull(terms.removedAt))).toHaveLength(
      1,
    );
    const restored = await loadMember(
      database.db,
      mapMember(baird, { congress: 119, stateCode: 'IN' }),
    );
    expect(restored).toMatchObject({ outcome: 'updated', removed: 1, restored: 1 });
    const live = await database.db
      .select({ code: districts.code })
      .from(terms)
      .innerJoin(districts, eq(districts.id, terms.districtId))
      .where(and(eq(terms.sourceRef, 'congress:119'), notRemoved(terms)));
    expect(live.map((row) => row.code)).toEqual(['IN-CD-04']);
    // Nothing is deleted: the corrected-away CD-05 term stays, marked removed.
    expect(await database.db.select().from(terms)).toHaveLength(2);
    expect(await database.db.select().from(terms).where(isNotNull(terms.removedAt))).toHaveLength(
      1,
    );
  });

  it('fails a member whose bioguide identifier belongs to another legislator, naming both', async () => {
    await seedReferenceData(database.db);
    const [other] = await database.db
      .insert(legislators)
      .values({
        level: 'federal',
        source: 'manual',
        sourceId: 'someone',
        slug: 'someone',
        displayName: 'Someone',
      })
      .returning({ id: legislators.id });
    await database.db
      .insert(legislatorIdentifiers)
      .values({ legislatorId: other?.id ?? '', scheme: 'bioguide', value: 'B001299' });
    const failure = await loadMember(
      database.db,
      mapMember(await detailOf('B001299'), { congress: 119, stateCode: 'IN' }),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SourceDataError);
    expect(String((failure as Error).message)).toContain(
      `already belongs to legislator ${other?.id}`,
    );
    expect(
      await database.db.select().from(legislators).where(eq(legislators.source, 'congress_gov')),
    ).toEqual([]);
  });

  it('fails a member whose district has no seeded row', async () => {
    await expect(
      loadMember(
        database.db,
        mapMember(await detailOf('B001307'), { congress: 119, stateCode: 'IN' }),
      ),
    ).rejects.toThrow(/no district row for IN-CD-04/);
  });
});

describe('deactivateMissingMembers', () => {
  it('deactivates absent members and closes their open terms at the congress boundary or detection', async () => {
    await seedReferenceData(database.db);
    const ids = await loadRecordedMembers(database.db, ['B001299', 'B001307']);
    const [district] = await database.db
      .select({ id: districts.id })
      .from(districts)
      .where(eq(districts.code, 'IN-CD-09'));
    await database.db.insert(terms).values({
      legislatorId: ids.get('B001307') ?? '',
      districtId: district?.id ?? '',
      chamber: 'house',
      startOn: '2023-01-03',
      sourceRef: 'congress:118',
    });
    const result = await deactivateMissingMembers(database.db, {
      presentBioguideIds: new Set(['B001299']),
      detectedOn: '2026-09-26',
    });
    expect(result).toEqual({ deactivatedCount: 1, approximatedDepartures: ['B001307'] });
    const baird = await database.db
      .select({ isActive: legislators.isActive })
      .from(legislators)
      .where(eq(legislators.sourceId, 'B001307'));
    expect(baird).toEqual([{ isActive: false }]);
    const bairdTerms = await database.db
      .select({ sourceRef: terms.sourceRef, endOn: terms.endOn })
      .from(terms)
      .where(eq(terms.legislatorId, ids.get('B001307') ?? ''))
      .orderBy(terms.startOn);
    expect(bairdTerms).toEqual([
      { sourceRef: 'congress:118', endOn: '2025-01-02' },
      { sourceRef: 'congress:119', endOn: '2026-09-25' },
    ]);
    const banks = await database.db
      .select({ isActive: legislators.isActive })
      .from(legislators)
      .where(eq(legislators.sourceId, 'B001299'));
    expect(banks).toEqual([{ isActive: true }]);
    expect(
      await deactivateMissingMembers(database.db, {
        presentBioguideIds: new Set(['B001299']),
        detectedOn: '2026-09-27',
      }),
    ).toEqual({
      deactivatedCount: 0,
      approximatedDepartures: [],
    });
  });

  it('a later listing reactivates the member and reopens the term', async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, ['B001307']);
    await deactivateMissingMembers(database.db, {
      presentBioguideIds: new Set(),
      detectedOn: '2027-01-10',
    });
    const [closed] = await database.db.select({ endOn: terms.endOn }).from(terms);
    expect(closed?.endOn).toBe('2027-01-02');
    await loadRecordedMembers(database.db, ['B001307']);
    const [reopened] = await database.db.select({ endOn: terms.endOn }).from(terms);
    const [baird] = await database.db.select({ isActive: legislators.isActive }).from(legislators);
    expect(reopened?.endOn).toBeNull();
    expect(baird?.isActive).toBe(true);
  });
});
