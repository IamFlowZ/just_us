import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import type { BillKey } from '../bill-types.js';
import type { BillActionItem } from '../congress-gov/schemas/bills.js';
import { readHydrationBundle } from '../testing/federal-fixtures.js';
import {
  actionChamber,
  actionClassification,
  actionSourceKeys,
  mapHydratedBill,
} from './bill-detail-mapper.js';

const HR1: BillKey = { congress: 119, type: 'hr', number: 1 };
const HR9535: BillKey = { congress: 119, type: 'hr', number: 9535 };
const S3359: BillKey = { congress: 119, type: 's', number: 3359 };
const TRACKED = new Map([
  ['B001307', 'legislator-baird'],
  ['S001188', 'legislator-stutzman'],
]);
const CONTEXT = { sessionId: 'session-119', legislatorIds: TRACKED, stateCode: 'IN' } as const;

const bundleFor = readHydrationBundle;

describe('mapHydratedBill: H.R. 1', () => {
  it('maps the bill row from the detail', async () => {
    const record = mapHydratedBill(await bundleFor(HR1), CONTEXT);
    expect(record.bill).toMatchObject({
      sourceId: '119-hr-1',
      identifier: 'H.R. 1',
      slug: 'hr-1-119',
      chamber: 'house',
      title: 'An act to provide for reconciliation pursuant to title II of H. Con. Res. 14.',
      policyArea: 'Economics and Public Finance',
      introducedOn: '2025-05-20',
      latestActionOn: '2025-07-04',
      latestActionText: 'Became Public Law No: 119-21.',
      sourceUrl: 'https://www.congress.gov/bill/119th-congress/house-bill/1',
      detailFetchedAt: new Date('2026-09-26T12:00:00.000Z'),
      sourceUpdatedAt: new Date('2026-09-19T23:26:15Z'),
    });
  });

  it('stores Indiana sponsorships only (the Texas sponsor is not one)', async () => {
    const record = mapHydratedBill(await bundleFor(HR1), CONTEXT);
    expect(record.sponsorships).toEqual([]);
    expect(record.unresolvedCount).toBe(0);
  });

  it('maps actions in source order with content keys, Eastern times, chambers and classes', async () => {
    const bundle = await bundleFor(HR1);
    const { actions } = mapHydratedBill(bundle, CONTEXT);
    expect(actions).toHaveLength(59);
    expect(actions.map((action) => action.sequence)).toEqual(
      Array.from({ length: 59 }, (_, index) => index + 1),
    );
    expect(new Set(actions.map((action) => action.sourceKey)).size).toBe(59);
    expect(actions[0]).toMatchObject({
      actedOn: '2025-07-04',
      actedAt: null,
      chamber: null,
      classification: ['president'],
      description: 'Became Public Law No: 119-21.',
    });
    const timed = actions.find((action) => action.actedAt !== null);
    expect(timed).toMatchObject({
      actedOn: '2025-07-03',
      actedAt: new Date('2025-07-03T18:31:40.000Z'),
      chamber: 'house',
    });
    expect(actions.filter((action) => action.chamber === 'senate').length).toBeGreaterThan(0);
    expect(actions.some((action) => action.classification[0] === 'became-law')).toBe(true);
  });

  it('keeps action keys stable when an action is inserted in the middle', async () => {
    const bundle = await bundleFor(HR1);
    const original = actionSourceKeys(bundle.actions);
    const inserted: BillActionItem = {
      actionDate: '2025-06-01',
      text: 'A new action.',
      type: 'Floor',
    };
    const withInsertion = actionSourceKeys([
      ...bundle.actions.slice(0, 10),
      inserted,
      ...bundle.actions.slice(10),
    ]);
    expect(withInsertion.filter((_key, index) => index !== 10)).toEqual(original);
    const repeated = actionSourceKeys([inserted, inserted, inserted]);
    expect(repeated[1]).toBe(`${repeated[0]}#2`);
    expect(repeated[2]).toBe(`${repeated[0]}#3`);
  });

  it('maps versions with GovInfo text URLs, link media types and Eastern publication dates', async () => {
    const { versions } = mapHydratedBill(await bundleFor(HR1), CONTEXT);
    expect(
      versions.map((version) => [version.sourceKey, version.publishedOn, version.textUrl]),
    ).toEqual([
      ['enr', null, 'https://api.govinfo.gov/packages/BILLS-119hr1enr/htm'],
      ['eas', '2025-07-01', 'https://api.govinfo.gov/packages/BILLS-119hr1eas/htm'],
      ['pcs', '2025-06-28', 'https://api.govinfo.gov/packages/BILLS-119hr1pcs/htm'],
      ['eh', '2025-05-22', 'https://api.govinfo.gov/packages/BILLS-119hr1eh/htm'],
      ['rh', '2025-05-20', 'https://api.govinfo.gov/packages/BILLS-119hr1rh/htm'],
      ['PLAW-119publ21', '2025-07-04', 'https://api.govinfo.gov/packages/PLAW-119publ21/htm'],
    ]);
    expect(versions[0]?.links.map((link) => link.media_type)).toEqual([
      'text/html',
      'application/pdf',
      'application/uslm+xml',
      'application/xml',
    ]);
    expect(versions[0]?.name).toBe('Enrolled Bill');
  });

  it('attaches CRS summaries to the nearest version; the newer of two on a version ranks higher', async () => {
    const { crsSummaries, deferredSummaryCount } = mapHydratedBill(await bundleFor(HR1), CONTEXT);
    expect(deferredSummaryCount).toBe(0);
    expect(
      crsSummaries.map((summary) => [summary.structured.versionCode, summary.versionSourceKey]),
    ).toEqual([
      ['00', 'rh'],
      ['07', 'rh'],
      ['53', 'eh'],
      ['49', 'PLAW-119publ21'],
    ]);
    const [introduced, reported] = crsSummaries;
    expect((reported?.rank ?? '') > (introduced?.rank ?? '')).toBe(true);
    expect(introduced?.headline).toBe('Introduced in House');
    expect(introduced?.inputSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(crsSummaries.every((summary) => !summary.bodyMarkdown.includes('<'))).toBe(true);
  });
});

describe('mapHydratedBill: H.R. 9535 (Indiana cosponsors, one withdrawn)', () => {
  it('keeps Indiana cosponsors with dates, withdrawals and original flags', async () => {
    const record = mapHydratedBill(await bundleFor(HR9535), CONTEXT);
    expect(record.sponsorships).toEqual([
      expect.objectContaining({
        legislatorId: 'legislator-baird',
        sponsorName: 'Rep. Baird, James R. [R-IN-4]',
        role: 'cosponsor',
        isPrimary: false,
        sponsoredOn: '2026-06-30',
        withdrawnOn: null,
        isOriginalCosponsor: true,
        sourceKey: 'cosponsor:B001307:2026-06-30',
      }),
      expect.objectContaining({
        legislatorId: null,
        role: 'cosponsor',
        sponsoredOn: '2026-06-30',
        withdrawnOn: '2026-07-22',
        isOriginalCosponsor: true,
        sourceKey: 'cosponsor:M001233:2026-06-30',
      }),
      expect.objectContaining({
        legislatorId: 'legislator-stutzman',
        sponsoredOn: '2026-07-27',
        isOriginalCosponsor: false,
        sourceKey: 'cosponsor:S001188:2026-07-27',
      }),
    ]);
    expect(record.unresolvedCount).toBe(1);
  });

  it('keeps a rejoining cosponsor’s first key (so its row id) and gives the rejoin its own', async () => {
    const bundle = await bundleFor(HR9535);
    const messmer = bundle.cosponsors.find((cosponsor) => cosponsor.bioguideId === 'M001233');
    if (messmer === undefined) {
      throw new Error('no Messmer');
    }
    const readded = { ...messmer, sponsorshipDate: '2026-08-01', sponsorshipWithdrawnDate: null };
    const before = mapHydratedBill(bundle, CONTEXT);
    const record = mapHydratedBill(
      { ...bundle, cosponsors: [...bundle.cosponsors, readded] },
      CONTEXT,
    );
    const keysAfter = record.sponsorships.map((sponsorship) => sponsorship.sourceKey);
    expect(keysAfter).toEqual([
      'cosponsor:B001307:2026-06-30',
      'cosponsor:M001233:2026-06-30',
      'cosponsor:S001188:2026-07-27',
      'cosponsor:M001233:2026-08-01',
    ]);
    // Every key from before the rejoin survives it unchanged.
    expect(keysAfter).toEqual(
      expect.arrayContaining(before.sponsorships.map((sponsorship) => sponsorship.sourceKey)),
    );
  });
});

describe('mapHydratedBill: invariants and sparse bills', () => {
  it('rejects a detail that describes another bill', async () => {
    const bundle = await bundleFor(HR1);
    expect(() =>
      mapHydratedBill({ ...bundle, key: { congress: 119, type: 'hr', number: 2 } }, CONTEXT),
    ).toThrow(SourceDataError);
  });

  it('defers summaries when the bill has no text versions yet', async () => {
    const bundle = await bundleFor(HR1);
    const record = mapHydratedBill({ ...bundle, textVersions: [] }, CONTEXT);
    expect(record.versions).toEqual([]);
    expect(record.crsSummaries).toEqual([]);
    expect(record.deferredSummaryCount).toBe(4);
  });

  it('maps a sparse Senate bill (no cosponsors container, no summaries)', async () => {
    const record = mapHydratedBill(await bundleFor({ congress: 119, type: 's', number: 5451 }), {
      ...CONTEXT,
      legislatorIds: new Map([['B001299', 'legislator-banks']]),
    });
    expect(record.sponsorships).toEqual([
      expect.objectContaining({
        role: 'sponsor',
        isPrimary: true,
        sponsoredOn: '2026-09-22',
        legislatorId: 'legislator-banks',
      }),
    ]);
    expect(record.versions.map((version) => version.sourceKey)).toEqual(['is']);
    expect(record.actions.map((action) => action.chamber)).toEqual(['senate', null]);
  });

  it('rejects a malformed action time and duplicate version keys', async () => {
    const bundle = await bundleFor(HR1);
    const [first, ...rest] = bundle.actions;
    if (first === undefined) {
      throw new Error('no actions');
    }
    expect(() =>
      mapHydratedBill(
        { ...bundle, actions: [{ ...first, actionTime: '25:00' }, ...rest] },
        CONTEXT,
      ),
    ).toThrow(/not a valid clock time/);
    const [version] = bundle.textVersions;
    if (version === undefined) {
      throw new Error('no versions');
    }
    expect(() => mapHydratedBill({ ...bundle, textVersions: [version, version] }, CONTEXT)).toThrow(
      /duplicate text version keys enr/,
    );
  });
});

describe('mapHydratedBill: S. 3359 (a Library of Congress action without text)', () => {
  // Recorded live: the M1-08 backfill failed this bill's hydration on `actions[1].text` (undefined)
  // before the schema accepted an absent text.
  const youngContext = { ...CONTEXT, legislatorIds: new Map([['Y000064', 'legislator-young']]) };

  it('keeps the action in source order with an empty description and its raw item', async () => {
    const record = mapHydratedBill(await bundleFor(S3359), youngContext);
    expect(
      record.actions.map((action) => [action.sequence, action.chamber, action.description]),
    ).toEqual([
      [
        1,
        'senate',
        'Read twice and referred to the Committee on Health, Education, Labor, and Pensions.',
      ],
      [2, null, ''],
      [3, null, 'Introduced in Senate'],
    ]);
    expect(record.actions[1]?.raw).toMatchObject({
      actionCode: 'Intro-S',
      actionDate: '2025-12-04',
    });
    expect(record.actions[1]?.raw).not.toHaveProperty('text');
    expect(record.sponsorships).toEqual([
      expect.objectContaining({
        role: 'cosponsor',
        legislatorId: 'legislator-young',
        sponsoredOn: '2025-12-04',
      }),
    ]);
  });

  it('hashes an absent text as null and every other key exactly as before', async () => {
    const { actions } = await bundleFor(S3359);
    const keyOf = (content: readonly unknown[]): string =>
      createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16);
    expect(actionSourceKeys(actions)).toEqual([
      keyOf([
        '2025-12-04',
        null,
        null,
        null,
        'Read twice and referred to the Committee on Health, Education, Labor, and Pensions.',
      ]),
      keyOf(['2025-12-04', null, '9', 'Intro-S', null]),
      keyOf(['2025-12-04', null, '9', '10000', 'Introduced in Senate']),
    ]);
  });
});

describe('action helpers', () => {
  it.each([
    [{ code: 0, name: 'Senate' }, 'senate'],
    [{ code: '1', name: 'House committee actions' }, 'house'],
    [{ code: 2, name: 'House floor actions' }, 'house'],
    [{ code: 9, name: 'Library of Congress' }, null],
    [{ name: 'Senate' }, 'senate'],
    [{ name: 'House floor actions' }, 'house'],
    [{ code: 7, name: 'Unknown' }, null],
    [null, null],
  ] as const)('%j → %s', (sourceSystem, chamber) => {
    expect(actionChamber({ actionDate: '2026-01-01', text: 't', sourceSystem })).toBe(chamber);
  });

  it('kebab-cases action types', () => {
    expect(actionClassification('BecameLaw')).toEqual(['became-law']);
    expect(actionClassification('IntroReferral')).toEqual(['intro-referral']);
    expect(actionClassification('Floor')).toEqual(['floor']);
    expect(actionClassification(null)).toEqual([]);
    expect(actionClassification('  ')).toEqual([]);
  });
});

describe('mapHydratedBill: the latest action by rule matches the API (M2-18 U1)', () => {
  /** Every bill with both a recorded detail and a recorded /actions list. */
  const RECORDED_PAIRS: readonly BillKey[] = [
    { congress: 119, type: 'hjres', number: 210 },
    { congress: 119, type: 'hr', number: 1 },
    { congress: 119, type: 'hr', number: 10556 },
    { congress: 119, type: 'hr', number: 1266 },
    { congress: 119, type: 'hr', number: 3424 },
    { congress: 119, type: 'hr', number: 361 },
    { congress: 119, type: 'hr', number: 5103 },
    { congress: 119, type: 'hr', number: 9535 },
    { congress: 119, type: 'hr', number: 9663 },
    { congress: 119, type: 's', number: 3359 },
    { congress: 119, type: 's', number: 3525 },
    { congress: 119, type: 's', number: 5451 },
    { congress: 119, type: 's', number: 942 },
  ];
  /** Bills with two or more actions on their newest date (the same-day tie the rule decides). */
  const SAME_DAY_TIES = ['hr-1', 'hr-10556', 'hr-361', 'hr-9535', 'hr-9663', 's-3359', 's-5451'];

  it.each(RECORDED_PAIRS.map((key) => [`${key.type}-${key.number}`, key] as const))(
    '%s: the rule over /actions equals the detail latestAction',
    async (_label, key) => {
      const bundle = await bundleFor(key);
      expect(bundle.actions.length).toBeGreaterThan(0);
      const record = mapHydratedBill(bundle, CONTEXT);
      expect({ on: record.bill.latestActionOn, text: record.bill.latestActionText }).toEqual({
        on: bundle.detail.value.latestAction?.actionDate,
        text: bundle.detail.value.latestAction?.text,
      });
    },
  );

  it.each(SAME_DAY_TIES)(
    '%s has a same-day tie on its newest date, won by the lowest sequence',
    async (label) => {
      const key = RECORDED_PAIRS.find(
        (candidate) => `${candidate.type}-${candidate.number}` === label,
      );
      if (key === undefined) {
        throw new Error(`no recorded pair ${label}`);
      }
      const { actions, bill } = mapHydratedBill(await bundleFor(key), CONTEXT);
      const newestDay = actions.filter((action) => action.actedOn === bill.latestActionOn);
      expect(newestDay.length).toBeGreaterThan(1);
      const lowest = newestDay.reduce((best, action) =>
        action.sequence < best.sequence ? action : best,
      );
      expect(bill.latestActionText).toBe(lowest.description);
    },
  );

  it('with an empty action list, falls back to the detail latestAction', async () => {
    const bundle = await bundleFor(HR1);
    const record = mapHydratedBill({ ...bundle, actions: [] }, CONTEXT);
    expect(record.bill.latestActionOn).toBe('2025-07-04');
    expect(record.bill.latestActionText).toBe('Became Public Law No: 119-21.');
  });

  it('with the newest action removed from the list, the next newest by the rule is latest', async () => {
    const bundle = await bundleFor(HR1);
    const record = mapHydratedBill({ ...bundle, actions: bundle.actions.slice(1) }, CONTEXT);
    const newestDate = record.actions
      .map((action) => action.actedOn)
      .toSorted()
      .at(-1);
    const expected = record.actions
      .filter((action) => action.actedOn === newestDate)
      .reduce((best, action) => (action.sequence < best.sequence ? action : best));
    expect(record.bill.latestActionOn).toBe(expected.actedOn);
    expect(record.bill.latestActionText).toBe(expected.description);
    // The rule reads the list, not the detail's own latestAction.
    expect(expected.sourceKey).not.toBe(mapHydratedBill(bundle, CONTEXT).actions[0]?.sourceKey);
  });
});
