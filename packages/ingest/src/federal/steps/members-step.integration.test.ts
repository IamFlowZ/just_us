import { districts, ingestRuns, legislatorIdentifiers, legislators, terms } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { memberUrl, stateMembersUrl } from '../congress-gov/congress-gov-urls.js';
import { seedReferenceData, snapshotTable } from '../testing/federal-database.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { runMembersStep } from './members-step.js';

const database = useIsolatedTestDatabase();

describe('runMembersStep (AC1)', () => {
  it('upserts 11 legislators with terms, districts, party, image, website; a re-run changes nothing', async () => {
    await seedReferenceData(database.db);
    const first = await runMembersStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'members' }),
    );
    expect(first).toMatchObject({ scope: 'federal:members:119', status: 'succeeded' });
    expect(first.counts).toMatchObject({
      fetched: 11,
      inserted: 11,
      updated: 0,
      unchanged: 0,
      failed: 0,
      deactivated: 0,
    });
    const rows = await database.db.select().from(legislators);
    expect(rows).toHaveLength(11);
    expect(
      rows.every(
        (row) =>
          row.party !== null && row.imageUrl !== null && row.websiteUrl !== null && row.isActive,
      ),
    ).toBe(true);
    const seats = await database.db
      .select({ code: districts.code })
      .from(terms)
      .innerJoin(districts, eq(districts.id, terms.districtId));
    expect(seats.map((seat) => seat.code).toSorted()).toEqual([
      'IN-CD-01',
      'IN-CD-02',
      'IN-CD-03',
      'IN-CD-04',
      'IN-CD-05',
      'IN-CD-06',
      'IN-CD-07',
      'IN-CD-08',
      'IN-CD-09',
      'IN-US-SEN',
      'IN-US-SEN',
    ]);
    const tables = [legislators, legislatorIdentifiers, terms] as const;
    const before = await Promise.all(tables.map((table) => snapshotTable(database.db, table)));
    const second = await runMembersStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'members' }),
    );
    expect(second.counts).toMatchObject({
      fetched: 11,
      inserted: 0,
      updated: 0,
      unchanged: 11,
      removed: 0,
      restored: 0,
    });
    expect(await Promise.all(tables.map((table) => snapshotTable(database.db, table)))).toEqual(
      before,
    );
    const runs = await database.db.select().from(ingestRuns);
    expect(runs.map((run) => [run.scope, run.status])).toEqual([
      ['federal:members:119', 'succeeded'],
      ['federal:members:119', 'succeeded'],
    ]);
    expect(runs[0]?.watermark).toEqual(new Date('2026-09-27T07:40:30Z'));
  });

  it('deactivates a federal legislator no longer listed and closes the open term', async () => {
    await seedReferenceData(database.db);
    const [former] = await database.db
      .insert(legislators)
      .values({
        level: 'federal',
        source: 'congress_gov',
        sourceId: 'P000615',
        slug: 'greg-pence',
        displayName: 'Greg Pence',
        isActive: true,
      })
      .returning({ id: legislators.id });
    const [district] = await database.db
      .select({ id: districts.id })
      .from(districts)
      .where(eq(districts.code, 'IN-CD-06'));
    await database.db.insert(terms).values({
      legislatorId: former?.id ?? '',
      districtId: district?.id ?? '',
      chamber: 'house',
      startOn: '2023-01-03',
      sourceRef: 'congress:118',
    });
    const report = await runMembersStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'members' }),
    );
    expect(report.counts.deactivated).toBe(1);
    const [row] = await database.db
      .select({ isActive: legislators.isActive })
      .from(legislators)
      .where(eq(legislators.sourceId, 'P000615'));
    expect(row?.isActive).toBe(false);
    const [term] = await database.db
      .select({ endOn: terms.endOn })
      .from(terms)
      .where(eq(terms.legislatorId, former?.id ?? ''));
    expect(term?.endOn).toBe('2025-01-02');
  });

  it('counts a failed member detail and keeps going; a failed detail never deactivates', async () => {
    await seedReferenceData(database.db);
    const faults = new Map([[memberUrl('C001072').href, 500]]);
    const report = await runMembersStep(
      createFederalHarness(database.db, { faults }).deps,
      federalOptions({ only: 'members' }),
    );
    expect(report.status).toBe('succeeded');
    expect(report.counts).toMatchObject({ inserted: 10, failed: 1, deactivated: 0 });
  });

  it('fails the step on an empty delegation list instead of deactivating everyone', async () => {
    await seedReferenceData(database.db);
    await runMembersStep(
      createFederalHarness(database.db).deps,
      federalOptions({ only: 'members' }),
    );
    const harness = createFederalHarness(database.db);
    const listed = await harness.deps.congressGov.listStateMembers(119, 'IN');
    const emptyList = {
      ...harness.deps.congressGov,
      listStateMembers: () => Promise.resolve({ ...listed, items: [] }),
    };
    const report = await runMembersStep(
      { ...harness.deps, congressGov: emptyList },
      federalOptions({ only: 'members' }),
    );
    expect(report).toMatchObject({ status: 'failed', error: { code: 'INGEST_SOURCE_DATA' } });
    const active = await database.db.select({ isActive: legislators.isActive }).from(legislators);
    expect(active.every((row) => row.isActive)).toBe(true);
  });

  it('fails the step when the delegation list cannot be read', async () => {
    await seedReferenceData(database.db);
    const faults = new Map([[stateMembersUrl(119, 'IN', { offset: 0, limit: 250 }).href, 400]]);
    const report = await runMembersStep(
      createFederalHarness(database.db, { faults }).deps,
      federalOptions({ only: 'members' }),
    );
    expect(report).toMatchObject({
      status: 'failed',
      watermark: null,
      error: { code: 'HTTP_STATUS' },
    });
    const [run] = await database.db.select().from(ingestRuns);
    expect(run).toMatchObject({ status: 'failed', watermark: null });
    expect(run?.error).toMatch(/^HTTP_STATUS: /);
  });
});
