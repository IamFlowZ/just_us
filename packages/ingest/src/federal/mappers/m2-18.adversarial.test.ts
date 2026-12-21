/**
 * M2-18 tester round (federal mappers): latest-action rule against every recorded fixture whose
 * detail and /actions list are both recorded, and a URL matrix through every federal URL field.
 */
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BillKey } from '../bill-types.js';
import { memberUrl } from '../congress-gov/congress-gov-urls.js';
import { memberDetailSchema } from '../congress-gov/schemas/members.js';
import {
  CONGRESS_GOV_FIXTURES_DIRECTORY,
  readHydrationBundle,
  readJsonFixture,
} from '../testing/federal-fixtures.js';
import { mapHydratedBill } from './bill-detail-mapper.js';
import { mapMember } from './member-mapper.js';

const CONTEXT = { sessionId: 'session', legislatorIds: new Map(), stateCode: 'IN' };

const KEYS: readonly BillKey[] = [
  { congress: 119, type: 'hr', number: 1 },
  { congress: 119, type: 'hr', number: 361 },
  { congress: 119, type: 'hr', number: 9535 },
  { congress: 119, type: 'hr', number: 9663 },
  { congress: 119, type: 'hr', number: 10556 },
  { congress: 119, type: 's', number: 3359 },
  { congress: 119, type: 's', number: 5451 },
];

describe('federal latest action vs the API latestAction (recorded)', () => {
  it.each(KEYS.map((key) => [`${key.type} ${key.number}`, key] as const))(
    '%s: mapper latest equals detail.latestAction (date and text)',
    async (_name, key) => {
      const bundle = await readHydrationBundle(key);
      const record = mapHydratedBill(bundle, CONTEXT);
      const api = bundle.detail.value.latestAction;
      expect(api).toBeDefined();
      expect(record.bill.latestActionOn).toBe(api?.actionDate);
      expect(record.bill.latestActionText).toBe(api?.text);
    },
  );

  it('reversed action list order does not change the answer when sequences are kept', async () => {
    const bundle = await readHydrationBundle(KEYS[0] as BillKey);
    const forward = mapHydratedBill(bundle, CONTEXT);
    const reversed = mapHydratedBill(
      { ...bundle, actions: [...bundle.actions].reverse() },
      CONTEXT,
    );
    // Sequence is list position, so reversing re-numbers; the newest DATE must still win.
    expect(reversed.bill.latestActionOn).toBe(forward.bill.latestActionOn);
  });

  it('no actions: the bill keeps detail.latestAction (fallback, never null when the API has one)', async () => {
    const bundle = await readHydrationBundle(KEYS[1] as BillKey);
    const record = mapHydratedBill({ ...bundle, actions: [] }, CONTEXT);
    expect(record.bill.latestActionOn).toBe(bundle.detail.value.latestAction?.actionDate);
    expect(record.bill.latestActionText).toBe(bundle.detail.value.latestAction?.text);
  });

  it('no actions and no detail.latestAction: null/null', async () => {
    const bundle = await readHydrationBundle(KEYS[1] as BillKey);
    const record = mapHydratedBill(
      {
        ...bundle,
        actions: [],
        detail: { ...bundle.detail, value: { ...bundle.detail.value, latestAction: undefined } },
      },
      CONTEXT,
    );
    expect(record.bill.latestActionOn).toBeNull();
    expect(record.bill.latestActionText).toBeNull();
  });
});

const REJECT_MATRIX: ReadonlyArray<readonly [string, string]> = [
  ['javascript', 'javascript:alert(1)'],
  ['data', 'data:text/html,hi'],
  ['ftp', 'ftp://example.gov/x'],
  ['protocol-relative', '//example.gov/x'],
  ['relative', '/img/x.jpg'],
  ['glued', 'https://a.govhttps://b.gov/x'],
  ['uppercase javascript', 'JavaScript:alert(1)'],
];
const ACCEPT_MATRIX: ReadonlyArray<readonly [string, string]> = [
  ['http', 'http://www.example.gov/x.jpg'],
  ['uppercase scheme', 'HTTPS://www.example.gov/x.jpg'],
  ['IDN', 'https://bücher.example.gov/x.jpg'],
  ['padded', '  https://www.example.gov/x.jpg  '],
];

async function memberDetail() {
  const success = await readJsonFixture(memberUrl('B001299'), memberDetailSchema);
  return success.value.member;
}

describe('federal member URL matrix', () => {
  it.each(REJECT_MATRIX)('imageUrl %s is nulled and counted, never stored', async (_n, bad) => {
    const member = await memberDetail();
    const depiction = member.depiction;
    if (depiction === undefined || depiction === null) throw new Error('fixture lost depiction');
    const mapped = mapMember(
      { ...member, depiction: { ...depiction, imageUrl: bad } },
      { congress: 119, stateCode: 'IN' },
    );
    expect(mapped.legislator.imageUrl).toBeNull();
    expect(mapped.rejectedUrls).toHaveLength(1);
    expect(JSON.stringify(mapped.rejectedUrls)).not.toContain('alert');
    expect(JSON.stringify(mapped.rejectedUrls)).not.toContain('/x');
  });
  it.each(ACCEPT_MATRIX)('imageUrl %s is accepted (trimmed)', async (_n, good) => {
    const member = await memberDetail();
    const depiction = member.depiction;
    if (depiction === undefined || depiction === null) throw new Error('fixture lost depiction');
    const mapped = mapMember(
      { ...member, depiction: { ...depiction, imageUrl: good } },
      { congress: 119, stateCode: 'IN' },
    );
    expect(mapped.legislator.imageUrl).toBe(good.trim());
    expect(mapped.rejectedUrls).toEqual([]);
  });
  it.each(REJECT_MATRIX)('officialWebsiteUrl %s is nulled', async (_n, bad) => {
    const member = await memberDetail();
    const mapped = mapMember(
      { ...member, officialWebsiteUrl: bad },
      { congress: 119, stateCode: 'IN' },
    );
    expect(mapped.legislator.websiteUrl).toBeNull();
    expect(mapped.rejectedUrls).toHaveLength(1);
  });
});

describe('fixture directory sanity', () => {
  it('has recorded actions fixtures', () => {
    expect(readdirSync(CONGRESS_GOV_FIXTURES_DIRECTORY).some((f) => f.includes('actions'))).toBe(
      true,
    );
  });
});
