/**
 * Tester: M4-01 acceptance and adversarial cases through the handlers against Postgres, with a
 * FakeSender. Every address is under .invalid.
 */
import {
  INDIANA_DISTRICT_CYCLE,
  magicLinkTokens,
  type SubscriberStatus,
  seedAll,
  subscriberDistricts,
  subscribers,
} from '@just-us/db';
import { findDistrictId, useTestDatabase } from '@just-us/db/testing';
import { parseEmailAddress, parseLinkToken, purgeSubscribers } from '@just-us/mail';
import { createFakeSender } from '@just-us/mail/testing';
import { createSecret } from '@just-us/shared';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSubscribeHarness,
  SUBSCRIBE_FORM_SECRET,
  SUBSCRIBE_NOW,
  type SubscribeHarness,
  subscribePost,
} from '../../testing/subscribe-harness.js';
import {
  type DistrictSelection,
  signDistrictSelection,
  verifyDistrictSelection,
} from './district-selection.js';
import { handleLinkRequest } from './handle-link-request.js';
import { handleSubscribeRequest } from './handle-subscribe-request.js';
import type { LinkAction } from './subscribe-outcome.js';
import type { SubscribeResponsePlan } from './subscribe-response.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const EMAIL = 'resident@example.invalid';
const TYPED_ADDRESS = '1 Nonexistent Fixture Way, Nowhere, IN 46999';
const STREET_SHAPE = /\d+\s+(?:[A-Z][a-z]+\s+)+(?:Way|St|Street|Ave|Avenue|Road|Rd|Drive|Lane)\b/;

describe('the digest sign-up, handler to database (M4-01)', () => {
  const testDatabase = useTestDatabase();
  let selection: DistrictSelection;
  let signed = '';
  let networks = 0;

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    const idOf = (code: string) => findDistrictId(testDatabase.db, code);
    selection = {
      districtIds: [
        await idOf('IN-CD-07'),
        await idOf('IN-US-SEN'),
        await idOf('IN-SD-46'),
        await idOf('IN-HD-97'),
      ],
      districtCycle: INDIANA_DISTRICT_CYCLE,
    };
    signed = signDistrictSelection(selection, SUBSCRIBE_FORM_SECRET, SUBSCRIBE_NOW);
  });

  const harness = (
    options: Parameters<typeof createSubscribeHarness>[0] = {},
    now = SUBSCRIBE_NOW,
  ): SubscribeHarness => {
    const built = createSubscribeHarness({ database: async () => testDatabase.db, ...options });
    return { ...built, services: { ...built.services, clock: { now: () => now } } };
  };
  const submit = (
    { services }: SubscribeHarness,
    fields: Readonly<Record<string, string>>,
    clientAddress?: string,
  ): Promise<SubscribeResponsePlan> => {
    networks += 1;
    return handleSubscribeRequest(() => services, {
      request: subscribePost(fields),
      clientAddress: clientAddress ?? `198.51.100.${networks % 250}`,
    });
  };
  const press = ({ services }: SubscribeHarness, action: LinkAction, rawToken: string) =>
    handleLinkRequest(() => services, { action, method: 'POST', rawToken });
  const linkTokens = (built: SubscribeHarness, index: number) => {
    const body = built.fakeSender.attempted[index]?.textBody ?? '';
    const of = (path: string): string =>
      new RegExp(`${path}([A-Za-z0-9_-]{43})`).exec(body)?.[1] ?? '';
    return { confirm: of('/subscribe/confirm/'), stop: of('/unsubscribe/') };
  };
  const settled = (built: SubscribeHarness, mails: number) =>
    vi.waitFor(() => {
      const lines = built.logRecords().filter((line) => line['action'] === 'confirm-email');
      expect(lines).toHaveLength(mails);
    });
  const expectCleanLog = (built: SubscribeHarness): void => {
    const log = built.rawLog();
    expect(log).not.toContain('@');
    expect(log).not.toMatch(STREET_SHAPE);
    expect(log).not.toMatch(/Nonexistent|46999|198\.51\.100|[A-Za-z0-9_-]{43}|v1\.\d/);
    for (const id of selection.districtIds) {
      expect(log).not.toContain(id);
    }
  };
  const row = async (email = EMAIL) =>
    (await testDatabase.db.select().from(subscribers).where(eq(subscribers.email, email)))[0];
  const insert = async (name: string, status: SubscriberStatus, confirmed = true) => {
    const [inserted] = await testDatabase.db
      .insert(subscribers)
      .values({
        email: `${name}@example.invalid`,
        unsubscribeToken: `stop-${name}`,
        status,
        confirmedAt: confirmed ? new Date(SUBSCRIBE_NOW - 30 * DAY_MS) : null,
      })
      .returning({ id: subscribers.id });
    return inserted?.id ?? '';
  };

  it('answers every state alike, and no answer waits for Postmark', async () => {
    const never = new Promise<never>(() => undefined);
    const built = harness({ sender: { send: () => never }, liftSuppression: () => never });
    await insert('pending', 'pending', false);
    await insert('active', 'active');
    await insert('unsubscribed', 'unsubscribed');
    await insert('stopped-before-confirming', 'unsubscribed', false);
    await insert('bounced', 'bounced');
    await insert('complained', 'complained');
    const cappedId = await insert('capped', 'pending', false);
    await testDatabase.db.insert(magicLinkTokens).values(
      [1, 2, 3].map((number) => ({
        subscriberId: cappedId,
        tokenHash: `capped-${number}`,
        purpose: 'confirm' as const,
        expiresAt: new Date(SUBSCRIBE_NOW + HOUR_MS),
        districtIds: [...selection.districtIds],
        districtCycle: selection.districtCycle,
        createdAt: new Date(SUBSCRIBE_NOW - HOUR_MS),
      })),
    );

    const plans: string[] = [];
    for (const name of [
      'new',
      'pending',
      'active',
      'unsubscribed',
      'stopped-before-confirming',
      'bounced',
      'complained',
      'capped',
    ]) {
      const startedAt = performance.now();
      plans.push(
        JSON.stringify(
          await submit(built, { email: `${name}@example.invalid`, districts: signed }),
        ),
      );
      // Coarse: the sender never settles, so this only guards against a stall on the way out.
      expect(performance.now() - startedAt, name).toBeLessThan(5_000);
    }
    expect(new Set(plans).size).toBe(1);
    expect(plans[0]).toContain('"status":200');
    expectCleanLog(built);
  });

  it('a mail that fails can be asked for again, up to three a day; earlier links keep working', async () => {
    const failing = createFakeSender({
      failWith: () => ({ kind: 'ambiguous', reason: 'timeout' }),
    });
    const built = harness({ sender: failing });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect(await submit(built, { email: EMAIL, districts: signed })).toMatchObject({
        status: 200,
      });
    }
    await vi.waitFor(() => expect(failing.attempted).toHaveLength(3));
    expect(await testDatabase.db.select().from(magicLinkTokens)).toHaveLength(3);
    const first = /confirm\/([A-Za-z0-9_-]{43})/.exec(failing.attempted[0]?.textBody ?? '')?.[1];
    expect(await press(built, 'confirm', first ?? '')).toMatchObject({ status: 200 });
    expect((await row())?.status).toBe('active');
    expectCleanLog(built);
  });

  it('a sender that throws an error quoting the address leaves no trace of it', async () => {
    const built = harness({
      sender: { send: () => Promise.reject(new Error(`422 ${EMAIL} ${TYPED_ADDRESS}`)) },
    });
    await submit(built, { email: EMAIL, districts: signed });
    await settled(built, 1);
    expectCleanLog(built);
  });

  it('refuses every bad hidden field with the same 400 page, and stores nothing', async () => {
    const built = harness();
    const changedId = signed.replace(selection.districtIds[0], selection.districtIds[3]);
    const otherSecret = signDistrictSelection(
      selection,
      createSecret('SUBSCRIBE_FORM_SECRET', 'another-secret-another-secret-0000'),
      SUBSCRIBE_NOW,
    );
    const expiredAtTheBoundary = signDistrictSelection(
      selection,
      SUBSCRIBE_FORM_SECRET,
      SUBSCRIBE_NOW - DAY_MS,
    );
    const plans = new Set<string>();
    for (const districts of [
      changedId,
      otherSecret,
      expiredAtTheBoundary,
      `${signed}x`,
      signed.slice(0, -1),
      '',
      TYPED_ADDRESS,
    ]) {
      const plan = await submit(built, { email: EMAIL, districts });
      expect(plan, districts).toMatchObject({ status: 400 });
      plans.add(JSON.stringify(plan));
    }
    expect(plans.size).toBe(1);
    expect(await testDatabase.db.select().from(subscribers)).toEqual([]);
    expect(
      verifyDistrictSelection(expiredAtTheBoundary, SUBSCRIBE_FORM_SECRET, SUBSCRIBE_NOW - 1_000)
        .ok,
    ).toBe(true);
    expectCleanLog(built);
  });

  it('by design (§3.1) a signed field is not tied to an address: it works for a second one', async () => {
    const built = harness();
    await submit(built, { email: EMAIL, districts: signed });
    await submit(built, { email: 'second@example.invalid', districts: signed });
    await settled(built, 2);
    expect(await testDatabase.db.select().from(subscribers)).toHaveLength(2);
  });

  it.each([
    ['header injection', 'a@example.invalid\r\nBcc: b@example.invalid'],
    ['two recipients', 'a@example.invalid,b@example.invalid'],
    ['display name', 'Resident <a@example.invalid>'],
    ['unicode local part', 'rés@example.invalid'],
    ['look-alike letter', '\u212Aa@example.invalid'],
    ['NUL', 'a\u0000@example.invalid'],
    ['local part of 65', `${'a'.repeat(65)}@example.invalid`],
    ['255 characters', `a@${`${'b'.repeat(60)}.`.repeat(4)}${'c'.repeat(9)}`],
    ['900 characters', `${'a'.repeat(890)}@x.invalid`],
    ['a street address', TYPED_ADDRESS],
  ])('refuses %s with a 422 that does not echo it', async (_label, email) => {
    const built = harness();
    const plan = await submit(built, { email, districts: signed });
    expect(plan).toMatchObject({ status: 422 });
    const rendered = JSON.stringify(plan).replace(signed, '').replace('name@example.com', '');
    expect(rendered).not.toContain('@');
    expect(rendered).not.toContain('Nonexistent');
    expect(await testDatabase.db.select().from(subscribers)).toEqual([]);
    expect(built.fakeSender.attempted).toEqual([]);
    expectCleanLog(built);
  });

  it('accepts 254 characters, and reads case and surrounding space as one address', async () => {
    const longest = `${'a'.repeat(64)}@${`${'b'.repeat(60)}.`.repeat(3)}${'c'.repeat(6)}`;
    expect(longest.length).toBeLessThanOrEqual(254);
    expect(parseEmailAddress(longest).ok).toBe(true);
    const built = harness();
    for (const email of ['  Resident@EXAMPLE.invalid\n', 'resident@example.invalid']) {
      await submit(built, { email, districts: signed });
    }
    await settled(built, 2);
    expect(await testDatabase.db.select().from(subscribers)).toMatchObject([
      { email: 'Resident@EXAMPLE.invalid' },
    ]);
    expect(built.fakeSender.attempted.map((mail) => mail.to.reveal())).toEqual([
      'Resident@EXAMPLE.invalid',
      'Resident@EXAMPLE.invalid',
    ]);
    // Plus-addressing is a different address to us: its own row and its own cap.
    await submit(built, { email: 'resident+1@example.invalid', districts: signed });
    expect(await testDatabase.db.select().from(subscribers)).toHaveLength(2);
  });

  it('eight requests at once for one address send three mails', async () => {
    const built = harness();
    await Promise.all(
      Array.from({ length: 8 }, () => submit(built, { email: EMAIL, districts: signed })),
    );
    await settled(built, 3);
    expect(built.fakeSender.attempted).toHaveLength(3);
    expect(await testDatabase.db.select().from(magicLinkTokens)).toHaveLength(3);
  });

  it('at the service cap a new and a known address see the same 503, and nothing is stored', async () => {
    const holder = await insert('holder', 'active');
    await testDatabase.db.insert(magicLinkTokens).values(
      Array.from({ length: 300 }, (_unused, number) => ({
        subscriberId: holder,
        tokenHash: `service-${number}`,
        purpose: 'confirm' as const,
        expiresAt: new Date(SUBSCRIBE_NOW + HOUR_MS),
        districtIds: [...selection.districtIds],
        districtCycle: selection.districtCycle,
        createdAt: new Date(SUBSCRIBE_NOW - HOUR_MS),
      })),
    );
    const built = harness();
    const unknown = await submit(built, { email: EMAIL, districts: signed });
    const known = await submit(built, { email: 'holder@example.invalid', districts: signed });
    expect(unknown).toMatchObject({ status: 503 });
    expect(JSON.stringify(known)).toBe(JSON.stringify(unknown));
    expect(JSON.stringify(unknown)).toContain('later');
    expect(await testDatabase.db.select().from(subscribers)).toHaveLength(1);
    expectCleanLog(built);
  });

  it('eight requests at once with 299 mails sent make exactly one more', async () => {
    const holder = await insert('holder', 'active');
    await testDatabase.db.insert(magicLinkTokens).values(
      Array.from({ length: 299 }, (_unused, number) => ({
        subscriberId: holder,
        tokenHash: `service-${number}`,
        purpose: 'confirm' as const,
        expiresAt: new Date(SUBSCRIBE_NOW + HOUR_MS),
        districtIds: [...selection.districtIds],
        districtCycle: selection.districtCycle,
        createdAt: new Date(SUBSCRIBE_NOW - HOUR_MS),
      })),
    );
    const built = harness();
    const plans = await Promise.all(
      Array.from({ length: 8 }, (_unused, number) =>
        submit(built, { email: `rush-${number}@example.invalid`, districts: signed }),
      ),
    );
    expect(plans.map(({ status }) => status).toSorted()).toEqual([200, ...Array(7).fill(503)]);
    await settled(built, 1);
    expect(await testDatabase.db.select().from(magicLinkTokens)).toHaveLength(300);
    expect(await testDatabase.db.select().from(subscribers)).toHaveLength(2);
  });

  it('one network gets ten at once, then one every six minutes; a /64 is one network', async () => {
    const built = harness();
    let clock = SUBSCRIBE_NOW;
    const services = { ...built.services, clock: { now: () => clock } };
    const timed = { ...built, services };
    const ask = (number: number) =>
      submit(
        timed,
        { email: `limit-${number}@example.invalid`, districts: signed },
        `2001:db8:1:2::${number.toString(16)}`,
      );
    for (let number = 1; number <= 10; number += 1) {
      expect(await ask(number), String(number)).toMatchObject({ status: 200 });
    }
    expect(await ask(11)).toMatchObject({ status: 429, headers: { 'Retry-After': '360' } });
    clock += 359_000;
    expect(await ask(12)).toMatchObject({ status: 429 });
    clock += 1_000;
    expect(await ask(13)).toMatchObject({ status: 200 });
    expect(await testDatabase.db.select().from(subscribers)).toHaveLength(11);
  });

  it('a confirm link works once, until the 24th hour, and never by GET', async () => {
    const built = harness();
    await submit(built, { email: EMAIL, districts: signed });
    await settled(built, 1);
    const { confirm } = linkTokens(built, 0);
    for (const method of ['GET', 'HEAD']) {
      await handleLinkRequest(() => built.services, {
        action: 'confirm',
        method,
        rawToken: confirm,
      });
    }
    expect((await row())?.status).toBe('pending');
    expect(await press(harness({}, SUBSCRIBE_NOW + DAY_MS), 'confirm', confirm)).toMatchObject({
      status: 410,
    });
    const lastMoment = harness({}, SUBSCRIBE_NOW + DAY_MS - 1);
    const first = await press(lastMoment, 'confirm', confirm);
    expect(first).toMatchObject({ status: 200 });
    expect(await press(lastMoment, 'confirm', confirm)).toEqual(first);
    expect(await testDatabase.db.select().from(subscriberDistricts)).toHaveLength(4);
  });

  it('an unknown token of the right shape shows one page; no token shows the same', async () => {
    const built = harness();
    const unknown = await press(built, 'unsubscribe', 'x'.repeat(43));
    expect(unknown).toMatchObject({ status: 404 });
    for (const raw of ['', 'short', `${'x'.repeat(43)}/`, "' or 1=1 --", 'x'.repeat(4_000)]) {
      expect(await press(built, 'unsubscribe', raw)).toEqual(unknown);
    }
    expect(parseLinkToken(undefined)).toBeNull();
    expectCleanLog(built);
  });

  it('after a stop, one link to confirm goes out, then none for a week', async () => {
    const built = harness();
    await submit(built, { email: EMAIL, districts: signed });
    await settled(built, 1);
    const stopped = await press(built, 'unsubscribe', linkTokens(built, 0).stop);
    expect(JSON.stringify(stopped)).toContain('You will get no more digests from us');
    expect(JSON.stringify(stopped)).toContain(
      'If someone enters this address in our form again, we will send one link to confirm, at most once a week.',
    );
    const askAt = (now: number) =>
      submit(
        { ...built, services: { ...built.services, clock: { now: () => now } } },
        { email: EMAIL, districts: signDistrictSelection(selection, SUBSCRIBE_FORM_SECRET, now) },
      );
    const firstAsk = SUBSCRIBE_NOW + HOUR_MS;
    const accepted = await askAt(firstAsk);
    await settled(built, 2);
    for (const now of [firstAsk + 1, firstAsk + DAY_MS, firstAsk + 7 * DAY_MS - 1]) {
      expect(await askAt(now)).toEqual(accepted);
      await purgeSubscribers(testDatabase.db, new Date(now));
    }
    expect(built.fakeSender.attempted).toHaveLength(2);
    // The purge forgets neither the stop nor the mail that was counted.
    expect(await row()).toMatchObject({ status: 'unsubscribed', confirmedAt: null });
    await askAt(firstAsk + 7 * DAY_MS);
    await settled(built, 3);
    expect(built.fakeSender.attempted).toHaveLength(3);
  });

  it('stopping from a bounced address ends its confirm link, and limits later ones', async () => {
    await insert('resident', 'bounced');
    await testDatabase.db.update(subscribers).set({ unsubscribeToken: 'u'.repeat(43) });
    const built = harness();
    await submit(built, { email: EMAIL, districts: signed });
    await settled(built, 1);
    const { confirm } = linkTokens(built, 0);
    expect(await press(built, 'unsubscribe', 'u'.repeat(43))).toMatchObject({ status: 200 });
    expect(await row()).toMatchObject({
      status: 'bounced',
      unsubscribedAt: new Date(SUBSCRIBE_NOW),
    });
    expect(await press(built, 'confirm', confirm)).toMatchObject({
      status: 410,
      view: { title: 'This link does not work' },
    });
    expect((await row())?.status).toBe('bounced');

    const hourLater = harness({ sender: built.fakeSender }, SUBSCRIBE_NOW + HOUR_MS);
    await submit(hourLater, { email: EMAIL, districts: signed });
    await settled(hourLater, 1);
    await submit(hourLater, { email: EMAIL, districts: signed });
    expect(built.fakeSender.attempted).toHaveLength(2);
  });

  it('an older link gives the districts it was sent for, and the newer one then says it does not work', async () => {
    const built = harness();
    await submit(built, { email: EMAIL, districts: signed });
    await settled(built, 1);
    const moved = {
      ...selection,
      districtIds: [
        await findDistrictId(testDatabase.db, 'IN-CD-05'),
        selection.districtIds[1],
        selection.districtIds[2],
        selection.districtIds[3],
      ] as const,
    };
    await submit(built, {
      email: EMAIL,
      districts: signDistrictSelection(moved, SUBSCRIBE_FORM_SECRET, SUBSCRIBE_NOW),
    });
    await settled(built, 2);
    expect(await press(built, 'confirm', linkTokens(built, 0).confirm)).toMatchObject({
      status: 200,
    });
    expect(await press(built, 'confirm', linkTokens(built, 1).confirm)).toMatchObject({
      status: 410,
    });
    const districts = await testDatabase.db.select().from(subscriberDistricts);
    expect(districts.map((district) => district.districtId).toSorted()).toEqual(
      [...selection.districtIds].toSorted(),
    );
    // The link that was pressed first is still fine to press twice.
    expect(await press(built, 'confirm', linkTokens(built, 0).confirm)).toMatchObject({
      status: 200,
    });
  });
});
