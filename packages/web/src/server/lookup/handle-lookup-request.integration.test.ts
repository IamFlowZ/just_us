/**
 * handleLookupRequest end to end against Postgres: the real geo lookup over recorded Census answers,
 * the real read-only server database (a test login role in justus_web_reader), the seeded districts
 * and the synthetic Statehouse roster. Resolved through the current list and through the 2020
 * fallback, with the captured log lines scanned for every location fragment.
 */
import { seedAll } from '@just-us/db';
import { resolveTestDatabaseConnectionString, useTestDatabase } from '@just-us/db/testing';
import {
  findForbiddenFragments,
  findLocationLogKeys,
  GEOCODER_FIXTURE_DIRECTORY,
  insertStatehouseRoster,
  LOCATION_REQUEST_FRAGMENTS,
  loadCascadeRecordings,
  pointLeakFragments,
  routedFetch,
  STATEHOUSE_ADDRESS_FRAGMENTS,
  STATEHOUSE_FIXTURE,
  statehouseGapRoutes,
} from '@just-us/geo/testing';
import { type FetchFunction, loadEnvironment, replayFetch } from '@just-us/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createLookupHandlerHarness,
  formPost,
  TEST_CLIENT_ADDRESS,
} from '../../testing/lookup-handler-harness.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from '../../testing/web-login-role-for-tests.js';
import { createServerDatabase } from '../server-database.js';
import { webEnvironmentSchema } from '../web-environment.js';
import { handleLookupRequest } from './handle-lookup-request.js';
import type { ResolvedView } from './lookup-view-model.js';

/** A pool error during these tests is a failure of the test environment, so it fails loudly. */
const FAIL_ON_POOL_ERROR = (error: unknown): never => {
  throw error;
};

/** Per process: roles are cluster-wide, so another worktree's run never drops this one. */
const HANDLER_TEST_ROLE = perProcessTestWebLoginRole(
  'justus_web_m2_09_handler',
  'integration-only-password-9c41',
);

describe('handleLookupRequest against Postgres', () => {
  const testDatabase = useTestDatabase();
  let webDatabaseUrl = '';

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      resolveTestDatabaseConnectionString(),
      HANDLER_TEST_ROLE,
    );
  });

  afterAll(async () => {
    await dropTestWebLoginRole(testDatabase.pool, HANDLER_TEST_ROLE);
  });

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertStatehouseRoster(testDatabase.db);
  });

  async function lookUp(fetch: FetchFunction) {
    const database = createServerDatabase(
      loadEnvironment(webEnvironmentSchema, { WEB_DATABASE_URL: webDatabaseUrl }),
      FAIL_ON_POOL_ERROR,
    );
    const subject = createLookupHandlerHarness({ fetch, database: () => database });
    const plan = await handleLookupRequest(subject.services, {
      request: formPost({ address: STATEHOUSE_FIXTURE.input }),
      clientAddress: TEST_CLIENT_ADDRESS,
    });
    return { subject, plan };
  }

  function resolvedOf(plan: Awaited<ReturnType<typeof lookUp>>['plan']): ResolvedView {
    if (plan.kind !== 'page' || plan.view.kind !== 'resolved') {
      throw new Error(`expected a resolved page, got ${plan.status}`);
    }
    return plan.view.resolved;
  }

  it('resolves the Statehouse through the current list as the read-only role, logging codes and counts only', async () => {
    const { subject, plan } = await lookUp(replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }));
    expect(plan).toMatchObject({ status: 200, headers: { 'Cache-Control': 'no-store' } });
    const view = resolvedOf(plan);
    expect(view.matchedAddress.reveal()).toBe(STATEHOUSE_FIXTURE.expected.matchedAddress);
    expect(view.fallbackNote).toBeNull();
    expect(view.zipNotice).toBeNull();
    expect(
      view.groups.flatMap((group) =>
        group.seats.flatMap((seat) => seat.holders.map((holder) => holder.name)),
      ),
    ).toEqual([
      'Test Representative CD-07',
      'Test Senator Class I',
      'Test Senator Class III',
      'Test State Senator SD-46',
      'Test State Representative HD-97',
    ]);
    expect(subject.requestLines()).toEqual([
      expect.objectContaining({
        outcome: 'resolved',
        benchmark: 'current',
        districtCodes: ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'],
        legislatorCount: 5,
        rosterComplete: true,
      }),
    ]);
    const forbidden = [
      STATEHOUSE_FIXTURE.input,
      ...STATEHOUSE_ADDRESS_FRAGMENTS,
      ...LOCATION_REQUEST_FRAGMENTS,
    ];
    const logText = subject
      .logRecords()
      .map(({ time: _time, ...rest }) => JSON.stringify(rest))
      .join('\n');
    expect(findForbiddenFragments(logText, forbidden)).toEqual([]);
    expect(findLocationLogKeys(subject.logRecords())).toEqual([]);
  });

  it('resolves through the 2020 fallback when the current list has a gap, saying so, with no point in any log', async () => {
    const recordings = await loadCascadeRecordings();
    const routed = routedFetch(statehouseGapRoutes(recordings));
    const { subject, plan } = await lookUp(routed.fetch);
    const view = resolvedOf(plan);
    expect(routed.kinds()).toEqual([
      'current-geographies',
      'fallback-locations',
      'point-geographies',
    ]);
    expect(view.fallbackNote).toContain('2020 Census address list');
    expect(subject.requestLines()).toEqual([
      expect.objectContaining({ outcome: 'resolved', benchmark: 'census2020', legislatorCount: 5 }),
    ]);
    const forbidden = [
      STATEHOUSE_FIXTURE.input,
      ...STATEHOUSE_ADDRESS_FRAGMENTS,
      ...LOCATION_REQUEST_FRAGMENTS,
      ...pointLeakFragments(recordings.statehousePoint),
    ];
    const logText = subject
      .logRecords()
      .map(({ time: _time, ...rest }) => JSON.stringify(rest))
      .join('\n');
    expect(findForbiddenFragments(logText, forbidden)).toEqual([]);
  });

  it('refuses to serve through the owner role: WEB_DATABASE_ROLE_NOT_READ_ONLY becomes failed (500)', async () => {
    const database = createServerDatabase(
      loadEnvironment(webEnvironmentSchema, {
        WEB_DATABASE_URL: resolveTestDatabaseConnectionString(),
      }),
      FAIL_ON_POOL_ERROR,
    );
    const subject = createLookupHandlerHarness({
      fetch: replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY }),
      database: () => database,
    });
    const plan = await handleLookupRequest(subject.services, {
      request: formPost({ address: STATEHOUSE_FIXTURE.input }),
      clientAddress: TEST_CLIENT_ADDRESS,
    });
    expect(plan).toMatchObject({ status: 500, view: { problem: { kind: 'failed' } } });
    expect(subject.requestLines()).toEqual([
      expect.objectContaining({ outcome: 'failed', level: 50 }),
    ]);
    expect(subject.rawLog()).toContain('WEB_DATABASE_ROLE_NOT_READ_ONLY');
    expect(subject.rawLog()).not.toMatch(/postgres(ql)?:\/\/[^\s"]*@/);
  });
});
