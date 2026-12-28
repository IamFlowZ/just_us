/**
 * The resolved path of handleLookupRequest without Postgres: the geo lookup is stubbed to return the
 * recorded Statehouse roster (the real path runs in handle-lookup-request.integration.test.ts). Covers
 * the ZIP check, both link states, and an invalid legislator slug becoming `failed` (500).
 */
import {
  findForbiddenFragments,
  findLocationLogKeys,
  STATEHOUSE_ADDRESS_FRAGMENTS,
  STATEHOUSE_FIXTURE,
} from '@just-us/geo/testing';
import type { FetchFunction } from '@just-us/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLookupHandlerHarness,
  formPost,
  HARNESS_NOW,
  TEST_CLIENT_ADDRESS,
  untouchableAwaitableDatabase,
} from '../../testing/lookup-handler-harness.js';
import { LOADED_FRESHNESS, STATEHOUSE_LEGISLATORS } from '../../testing/lookup-test-data.js';
import { toDistrictSelection } from '../subscribe/district-selection.js';
import { SUBSCRIPTION_OFFER_FAILED_MESSAGE } from '../subscribe/subscribe-log.js';
import { handleLookupRequest, type LookupRequestInput } from './handle-lookup-request.js';
import type { LookupResponsePlan } from './lookup-response.js';
import type { ResolvedView } from './lookup-view-model.js';

const state = vi.hoisted(() => ({ legislatorPagesBuilt: false, slugThrows: false }));

vi.mock('@just-us/geo', async (importOriginal) => {
  const original = await importOriginal<typeof import('@just-us/geo')>();
  const { addressLookupOf, STATEHOUSE_LEGISLATORS, STATEHOUSE_MATCHED_ADDRESS_TEXT } = await import(
    '../../testing/lookup-test-data.js'
  );
  const { ok } = await import('@just-us/shared');
  return {
    ...original,
    lookupLegislatorsForAddress: async () =>
      ok(
        addressLookupOf({
          legislators: STATEHOUSE_LEGISLATORS,
          matchedAddressText: STATEHOUSE_MATCHED_ADDRESS_TEXT,
          benchmark: 'current',
        }),
      ),
  };
});

vi.mock('../data-freshness.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../data-freshness.js')>();
  const { LOADED_FRESHNESS: loaded } = await import('../../testing/lookup-test-data.js');
  return { ...original, readDataFreshness: async () => loaded };
});

vi.mock('./legislator-links.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./legislator-links.js')>();
  return {
    ...original,
    isPageTypeBuilt: () => state.legislatorPagesBuilt,
    legislatorPath: (slug: string) => {
      if (state.slugThrows) {
        throw new Error(`legislator slug "${slug}" cannot form a path`);
      }
      return original.legislatorPath(slug);
    },
  };
});

const UNUSED_FETCH: FetchFunction = () =>
  Promise.reject(new Error('the stubbed lookup fetches nothing'));

afterEach(() => {
  state.legislatorPagesBuilt = false;
  state.slugThrows = false;
});

async function lookUp(
  address: string,
  offerSubscription?: LookupRequestInput['offerSubscription'],
) {
  const subject = createLookupHandlerHarness({
    fetch: UNUSED_FETCH,
    database: async () => untouchableAwaitableDatabase(),
  });
  const plan = await handleLookupRequest(subject.services, {
    request: formPost({ address }),
    clientAddress: TEST_CLIENT_ADDRESS,
    ...(offerSubscription === undefined ? {} : { offerSubscription }),
  });
  return { subject, plan };
}

function resolvedOf(plan: LookupResponsePlan): ResolvedView {
  if (plan.kind !== 'page' || plan.view.kind !== 'resolved') {
    throw new Error('expected a resolved page');
  }
  return plan.view.resolved;
}

describe('handleLookupRequest: resolved', () => {
  it('answers 200 with the five legislators, the freshness, and one info line of codes and counts', async () => {
    const { subject, plan } = await lookUp(STATEHOUSE_FIXTURE.input);
    expect(plan).toMatchObject({
      kind: 'page',
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
    const view = resolvedOf(plan);
    expect(view.freshness).toEqual(LOADED_FRESHNESS);
    expect(view.zipNotice).toBeNull();
    expect(subject.requestLines()).toEqual([
      expect.objectContaining({
        level: 30,
        outcome: 'resolved',
        benchmark: 'current',
        districtCodes: ['IN-CD-07', 'IN-US-SEN', 'IN-SD-46', 'IN-HD-97'],
        legislatorCount: 5,
        rosterComplete: true,
        httpStatus: 200,
      }),
    ]);
    const logText = subject.rawLog();
    expect(
      findForbiddenFragments(logText, [STATEHOUSE_FIXTURE.input, ...STATEHOUSE_ADDRESS_FRAGMENTS]),
    ).toEqual([]);
    expect(findLocationLogKeys(subject.logRecords())).toEqual([]);
    // The ZIP check's word is never logged.
    expect(logText).not.toMatch(/zip-(?:changed|unchanged)|no-zip/);
  });

  it('offers the digest form for the four districts, and for nothing that names the address', async () => {
    const offered = vi.fn<NonNullable<LookupRequestInput['offerSubscription']>>(() => 'v1.signed');
    const { plan } = await lookUp(STATEHOUSE_FIXTURE.input, offered);
    expect(resolvedOf(plan).subscriptionOffer).toEqual({ selectionValue: 'v1.signed' });
    expect(offered.mock.calls).toEqual([
      [toDistrictSelection(STATEHOUSE_LEGISLATORS), HARNESS_NOW],
    ]);
  });

  it('answers without the form when mail is off, or when signing fails (with one error line)', async () => {
    const off = await lookUp(STATEHOUSE_FIXTURE.input, () => null);
    expect(resolvedOf(off.plan).subscriptionOffer).toBeNull();
    const failing = await lookUp(STATEHOUSE_FIXTURE.input, () => {
      throw new TypeError(`canary ${STATEHOUSE_FIXTURE.input}`);
    });
    expect(failing.plan).toMatchObject({ status: 200 });
    expect(resolvedOf(failing.plan).subscriptionOffer).toBeNull();
    const errorLines = failing.subject.logRecords().filter((record) => record['level'] === 50);
    expect(errorLines).toMatchObject([
      { msg: SUBSCRIPTION_OFFER_FAILED_MESSAGE, errorName: 'TypeError', errorCode: null },
    ]);
    expect(failing.subject.rawLog()).not.toContain('canary');
  });

  it('shows the ZIP notice when the typed ZIP differs from the match', async () => {
    const { plan } = await lookUp('200 W Washington St, Indianapolis, IN 46201');
    expect(resolvedOf(plan).zipNotice).toBe(
      'The ZIP code in this match is different from the one you entered. Check that this is your address.',
    );
  });

  it('renders names unlinked until the legislator page type is built, then links /legislators/<slug>', async () => {
    const unlinked = resolvedOf((await lookUp(STATEHOUSE_FIXTURE.input)).plan);
    expect(
      unlinked.groups.flatMap((group) =>
        group.seats.flatMap((seat) => seat.holders.map((holder) => holder.href)),
      ),
    ).toEqual([null, null, null, null, null]);
    state.legislatorPagesBuilt = true;
    const linked = resolvedOf((await lookUp(STATEHOUSE_FIXTURE.input)).plan);
    for (const href of linked.groups.flatMap((group) =>
      group.seats.flatMap((seat) => seat.holders.map((holder) => holder.href)),
    )) {
      expect(href).toMatch(/^\/legislators\/[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
  });

  it('turns a slug that cannot form a path into failed (500), logged once at error, never the address', async () => {
    state.legislatorPagesBuilt = true;
    state.slugThrows = true;
    const { subject, plan } = await lookUp(STATEHOUSE_FIXTURE.input);
    expect(plan).toMatchObject({ status: 500, view: { problem: { kind: 'failed' } } });
    expect(subject.requestLines()).toEqual([
      expect.objectContaining({ level: 50, outcome: 'failed', httpStatus: 500 }),
    ]);
    expect(
      findForbiddenFragments(subject.rawLog(), [
        STATEHOUSE_FIXTURE.input,
        ...STATEHOUSE_ADDRESS_FRAGMENTS,
      ]),
    ).toEqual([]);
  });
});
