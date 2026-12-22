import { ingestRuns, legislatorIdentifiers } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import type { FetchFunction } from '@just-us/shared';
import { asc } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createFakeRunLock, LOCK_LOST_RUN_ERROR_PREFIX } from '../common/testing/run-lock-loss.js';
import { cvcMemberDataUrl } from '../federal/senate/senate-gov-urls.js';
import {
  createSenateVotesDependencies,
  type SenateVotesDependencies,
} from '../federal/senate/senate-votes-dependencies.js';
import { createSenateVotesReader } from '../federal/senate/senate-votes-reader.js';
import {
  createCapturingLogger,
  insertFederalLegislators,
  insertLisIdentifiers,
} from '../federal/senate/testing/database-fixtures.js';
import {
  createManualClock,
  createTestHttpClient,
  replayFixtures,
  routeFetch,
} from '../federal/senate/testing/test-http.js';
import { CROSSWALK_SCOPE, runLegislatorCrosswalk } from './legislator-crosswalk.js';

describe('runLegislatorCrosswalk', () => {
  const testDatabase = useTestDatabase();
  const clock = createManualClock(new Date('2026-09-27T12:00:00Z'));

  function dependencies(
    options: { readonly dryRun?: boolean; readonly fetch?: FetchFunction } = {},
  ): SenateVotesDependencies {
    return createSenateVotesDependencies(
      {
        db: testDatabase.db,
        http: createTestHttpClient(options.fetch ?? replayFixtures()),
        logger: createCapturingLogger().logger,
        clock,
      },
      { dryRun: options.dryRun ?? false },
    );
  }

  async function identifiers(): Promise<readonly (readonly [string, string, string])[]> {
    const rows = await testDatabase.db
      .select()
      .from(legislatorIdentifiers)
      .orderBy(asc(legislatorIdentifiers.value), asc(legislatorIdentifiers.scheme));
    return rows.map((row) => [row.legislatorId, row.scheme, row.value] as const);
  }

  /** Every identifier the crosswalk itself could have written (the members step writes bioguide). */
  async function crosswalkIdentifiers(): Promise<readonly (readonly [string, string, string])[]> {
    return (await identifiers()).filter(([, scheme]) => scheme !== 'bioguide');
  }

  it('links every scheme for existing legislators; Young = S391 and Banks = S429 resolve', async () => {
    const legislators = await insertFederalLegislators(testDatabase.db);
    const young = legislators.get('Y000064') ?? '';
    const banks = legislators.get('B001299') ?? '';
    const carson = legislators.get('C001072') ?? '';
    const report = await runLegislatorCrosswalk(dependencies());

    expect(report).toMatchObject({
      scope: CROSSWALK_SCOPE,
      status: 'succeeded',
      watermark: null,
      error: null,
    });
    // 20 desired rows: the 3 bioguide rows the members step already wrote are unchanged (M1-08:
    // the crosswalk resolves bioguide ids through legislator_identifiers, as M1-04 does).
    expect(report.counts).toEqual({
      fetched: 4 + 13,
      inserted: 17,
      updated: 0,
      unchanged: 3,
      restored: 0,
      removed: 0,
      skipped: 0,
      failed: 0,
    });
    const stored = await identifiers();
    expect(
      stored
        .filter(([id]) => id === young)
        .map(([, scheme, value]) => [scheme, value])
        .toSorted(),
    ).toEqual([
      ['bioguide', 'Y000064'],
      ['fec', 'S6IN00191'],
      ['govtrack', '412428'],
      ['lis', 'S391'],
      ['opensecrets', 'N00030670'],
      ['wikidata', 'Q25483'],
      ['wikipedia', 'Todd Young'],
    ]);
    expect(stored.filter(([id]) => id === banks)).toHaveLength(7);
    expect(
      stored
        .filter(([id]) => id === carson)
        .map(([, scheme]) => scheme)
        .toSorted(),
    ).toEqual(['bioguide', 'fec', 'govtrack', 'opensecrets', 'wikidata', 'wikipedia']);
    expect(await createSenateVotesReader(testDatabase.db).loadLisLegislatorIds()).toEqual(
      new Map([
        ['S391', young],
        ['S429', banks],
      ]),
    );
    const runs = await testDatabase.db.select().from(ingestRuns);
    expect(runs).toEqual([
      expect.objectContaining({
        source: 'senate_gov',
        scope: 'federal:identifiers',
        since: null,
        status: 'succeeded',
        watermark: null,
        counts: report.counts,
      }),
    ]);
  });

  it('writes nothing on a second run', async () => {
    await insertFederalLegislators(testDatabase.db);
    await runLegislatorCrosswalk(dependencies());
    const before = await identifiers();
    const second = await runLegislatorCrosswalk(dependencies());
    expect(second.counts).toMatchObject({ inserted: 0, updated: 0, unchanged: 20, failed: 0 });
    expect(await identifiers()).toEqual(before);
    expect(await testDatabase.db.select().from(ingestRuns)).toHaveLength(2);
  });

  it('leaves a (scheme, value) held by another legislator untouched and counts it failed', async () => {
    const legislators = await insertFederalLegislators(testDatabase.db);
    const carson = legislators.get('C001072') ?? '';
    await insertLisIdentifiers(testDatabase.db, [['S391', carson]]);
    const report = await runLegislatorCrosswalk(dependencies());
    expect(report.status).toBe('succeeded');
    expect(report.counts.failed).toBe(1);
    expect(report.counts.failedByKind).toEqual({ 'identifier-conflict': 1 });
    expect(report.counts.inserted).toBe(16);
    const lisRows = (await identifiers()).filter(([, scheme]) => scheme === 'lis');
    expect(lisRows).toEqual([
      [carson, 'lis', 'S391'],
      [legislators.get('B001299'), 'lis', 'S429'],
    ]);
  });

  it('updates a stale value in place and counts a legislator missing from both files as skipped', async () => {
    const legislators = await insertFederalLegislators(testDatabase.db, [
      { bioguideId: 'Y000064', slug: 'todd-young', displayName: 'Todd Young' },
      { bioguideId: 'Z999999', slug: 'nobody', displayName: 'Nobody' },
    ]);
    const young = legislators.get('Y000064') ?? '';
    await insertLisIdentifiers(testDatabase.db, [['S000', young]]);
    const report = await runLegislatorCrosswalk(dependencies());
    expect(report.counts).toMatchObject({ updated: 1, inserted: 5, unchanged: 2, skipped: 1 });
    expect((await identifiers()).find(([id, scheme]) => id === young && scheme === 'lis')).toEqual([
      young,
      'lis',
      'S391',
    ]);
  });

  it('with no legislators yet writes nothing and succeeds', async () => {
    const report = await runLegislatorCrosswalk(dependencies());
    expect(report).toMatchObject({ status: 'succeeded', counts: { inserted: 0, fetched: 17 } });
    expect(await identifiers()).toEqual([]);
  });

  it('fails the step (not the process) when cvc_member_data.xml redirects', async () => {
    await insertFederalLegislators(testDatabase.db);
    const redirect: FetchFunction = () =>
      Promise.resolve(
        new Response(null, {
          status: 302,
          headers: {
            location:
              'https://www.senate.gov/pagelayout/general/one_item_and_teasers/file_not_found.htm',
          },
        }),
      );
    const report = await runLegislatorCrosswalk(
      dependencies({
        fetch: routeFetch(new Map([[cvcMemberDataUrl().href, redirect]]), replayFixtures()),
      }),
    );
    expect(report.status).toBe('failed');
    expect(report.error?.code).toBe('HTTP_UNEXPECTED_MISS');
    expect(await crosswalkIdentifiers()).toEqual([]);
    const [run] = await testDatabase.db.select().from(ingestRuns);
    expect(run).toMatchObject({ status: 'failed', scope: 'federal:identifiers' });
    expect(run?.error?.startsWith('HTTP_UNEXPECTED_MISS: ')).toBe(true);
  });

  it('dry run: reports the plan and writes nothing', async () => {
    await insertFederalLegislators(testDatabase.db);
    const report = await runLegislatorCrosswalk(dependencies({ dryRun: true }));
    expect(report.counts).toMatchObject({ inserted: 17, updated: 0 });
    expect(await crosswalkIdentifiers()).toEqual([]);
    expect(await testDatabase.db.select().from(ingestRuns)).toEqual([]);
  });

  // M1-16: a lock lost during the identifier write.
  it('fails the row with INGEST_RUN_LOCK_LOST and keeps the counts of what was written', async () => {
    await insertFederalLegislators(testDatabase.db);
    const lock = createFakeRunLock(0x4a55_0104);
    const base = createSenateVotesDependencies(
      {
        db: testDatabase.db,
        http: createTestHttpClient(replayFixtures()),
        logger: createCapturingLogger().logger,
        clock,
        lockLost: lock.signal,
      },
      { dryRun: false },
    );
    const report = await runLegislatorCrosswalk({
      ...base,
      writer: {
        ...base.writer,
        applyIdentifierPlan: async (plan) => {
          const applied = await base.writer.applyIdentifierPlan(plan);
          lock.lose();
          return applied;
        },
      },
    });

    expect(report.status).toBe('failed');
    expect(report.counts.inserted).toBeGreaterThan(0);
    const [row] = await testDatabase.db
      .select({ status: ingestRuns.status, error: ingestRuns.error, counts: ingestRuns.counts })
      .from(ingestRuns);
    expect(row?.status).toBe('failed');
    expect(row?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    expect(row?.counts).toEqual(report.counts);
  });
});
