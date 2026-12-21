import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assembleBulkBillRecords } from '../bulk/assemble-bulk-bill-records.js';
import { readBulkCsvArchive } from '../bulk/read-bulk-csv-archive.js';
import { readZipArchive } from '../bulk/zip-archive.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesBillRecord } from '../records/bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import {
  BULK_TRIMMED_ARCHIVE_PATH,
  RECORDED_AT,
  RECORDED_BILL_IDENTIFIERS,
  type RECORDED_DIGEST_EDGE_IDENTIFIERS,
  RECORDED_FORMER_MEMBER_ID,
  type RecordedBillsPage,
  recordedBill,
  recordedBills,
  recordedDigestEdgeBill,
  recordedDirectory,
  recordedLegislatorId,
} from '../test-support/recorded-fixtures.js';
import { type BillBundle, type BillMappingContext, mapBillRecord } from './map-bill.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const CONTEXT: BillMappingContext = {
  sessionId: SESSION_ID,
  sessionIdentifier: '2026',
  directory: recordedDirectory(),
  previous: NO_PREVIOUS_RESOLUTIONS,
};

function apiRecord(identifier: (typeof RECORDED_BILL_IDENTIFIERS)[number]): OpenStatesBillRecord {
  return toBillRecordFromApi(recordedBill(identifier), RECORDED_AT);
}

function pageRecord(page: RecordedBillsPage, identifier: string): OpenStatesBillRecord {
  const bill = recordedBills(page).find((candidate) => candidate.identifier === identifier);
  if (bill === undefined) {
    throw new Error(`No recorded ${identifier} on ${page}`);
  }
  return toBillRecordFromApi(bill, RECORDED_AT);
}

function bundleOf(record: OpenStatesBillRecord): BillBundle {
  const mapped = mapBillRecord(record, CONTEXT);
  if (!mapped.ok) {
    throw new Error(`${mapped.error.kind}: ${mapped.error.message}`);
  }
  return mapped.value;
}

function failureKind(record: OpenStatesBillRecord): string | null {
  const mapped = mapBillRecord(record, CONTEXT);
  return mapped.ok ? null : mapped.error.kind;
}

const hb1065 = apiRecord('HB 1065');
const sb164 = apiRecord('SB 164');
const hb1032 = apiRecord('HB 1032');

describe('mapBillRecord: the bill row (design §3.7, recorded HB 1065)', () => {
  const bundle = bundleOf(hb1065);

  it('derives every column', () => {
    expect(bundle.bill).toEqual({
      level: 'state',
      source: 'openstates',
      sourceId: 'ocd-bill/ea6b8c9c-fd0b-4f51-87db-c6a8d56eed75',
      sessionId: SESSION_ID,
      chamber: 'house',
      billType: 'hb',
      number: 1065,
      identifier: 'HB 1065',
      slug: 'hb-1065-2026',
      title: 'Ban on gratuities for public officials.',
      subjects: [
        'CIVIL LAW AND PROCEDURE; Liabilities, Damages, and Penalties',
        'CRIMINAL LAW AND PROCEDURE; Creation of New Offenses',
        'LOCAL ELECTED OFFICIALS; Generally',
      ],
      // The lowest-order action: 'Authored by Representative Slager'.
      introducedOn: '2025-12-05',
      // The highest-order action, derived rather than copied, so both adapters agree.
      latestActionOn: '2026-02-25',
      latestActionText: 'House dissented from Senate amendments',
      detailFetchedAt: new Date(RECORDED_AT),
      // The official IGA bill page, which both adapters carry (not openstates_url).
      sourceUrl: 'https://iga.in.gov/legislative/2026/bills/house/1065',
      sourceUpdatedAt: new Date('2026-07-09T05:09:41.999Z'),
      raw: hb1065.raw,
    });
    expect(bundle.issues).toEqual([]);
  });

  it('keeps the adapter-tagged payload as raw', () => {
    expect(bundle.bill.raw).toMatchObject({ adapter: 'openstates-api-v3' });
  });

  it('takes the chamber of origin from from_organization (SB 164: senate)', () => {
    expect(bundleOf(sb164).bill).toMatchObject({
      chamber: 'senate',
      billType: 'sb',
      slug: 'sb-164-2026',
    });
  });

  it('falls back to openstates_url, then null, for the source URL (synthetic: no IGA page)', () => {
    const withoutIgaPage = { ...hb1065, sources: [] };
    expect(bundleOf(withoutIgaPage).bill.sourceUrl).toBe(
      'https://openstates.org/in/bills/2026/HB1065/',
    );
    expect(bundleOf({ ...withoutIgaPage, openstatesUrl: null }).bill.sourceUrl).toBeNull();
  });

  it('has no introduced or latest action without actions (synthetic)', () => {
    expect(bundleOf({ ...hb1065, actions: [] }).bill).toMatchObject({
      introducedOn: null,
      latestActionOn: null,
      latestActionText: null,
    });
  });
});

describe('mapBillRecord: failures fatal for one bill', () => {
  it.each([
    ['bill-identifier', { identifier: 'XYZ 1' }],
    ['origin-chamber', { originOrganizationClassification: 'executive' }],
  ] as const)('%s (synthetic)', (kind, override) => {
    expect(failureKind({ ...hb1065, ...override })).toBe(kind);
  });

  it('action-date (synthetic: an action without a usable date)', () => {
    const [first, ...rest] = hb1065.actions;
    if (first === undefined) {
      throw new Error('fixture lost actions');
    }
    expect(failureKind({ ...hb1065, actions: [{ ...first, date: '12/05/2025' }, ...rest] })).toBe(
      'action-date',
    );
  });

  it('duplicate-action-order (synthetic: two actions with order 0)', () => {
    const [first, second, ...rest] = hb1065.actions;
    if (first === undefined || second === undefined) {
      throw new Error('fixture lost actions');
    }
    expect(
      failureKind({ ...hb1065, actions: [first, { ...second, order: first.order }, ...rest] }),
    ).toBe('duplicate-action-order');
  });

  it("a vote's own failure fails the bill (synthetic: vote organization 'legislature')", () => {
    const votes = (hb1065.votes ?? []).map((vote) => ({
      ...vote,
      organizationClassification: 'legislature',
    }));
    const mapped = mapBillRecord({ ...hb1065, votes }, CONTEXT);
    expect(mapped.ok ? null : mapped.error).toMatchObject({
      kind: 'vote-chamber',
      openstatesBillId: hb1065.openstatesBillId,
      identifier: 'HB 1065',
    });
  });
});

describe('mapBillRecord: sponsorships', () => {
  it('puts authors and coauthors in the chamber of origin, sponsors and cosponsors in the other (HB 1065)', () => {
    expect(bundleOf(hb1065).sponsorships).toEqual([
      {
        legislatorId: recordedLegislatorId('ocd-person/b71e9f3a-2c59-4e18-80e6-da0a7cc51648'),
        sponsorName: 'Harold Slager',
        role: 'author',
        isPrimary: true,
        chamber: 'house',
        sourceKey: 'author:ocd-person/b71e9f3a-2c59-4e18-80e6-da0a7cc51648',
      },
      {
        legislatorId: recordedLegislatorId('ocd-person/df8a1659-63b2-4e11-8dce-17bce11f8162'),
        sponsorName: 'Julie Olthoff',
        role: 'coauthor',
        isPrimary: false,
        chamber: 'house',
        sourceKey: 'coauthor:ocd-person/df8a1659-63b2-4e11-8dce-17bce11f8162',
      },
      {
        legislatorId: recordedLegislatorId('ocd-person/0b243d61-c607-4711-bc54-aecc21281540'),
        sponsorName: 'Rick Niemeyer',
        role: 'sponsor',
        isPrimary: true,
        chamber: 'senate',
        sourceKey: 'sponsor:ocd-person/0b243d61-c607-4711-bc54-aecc21281540',
      },
      {
        legislatorId: recordedLegislatorId('ocd-person/b5e2b0b8-ae2a-4852-9c40-c9bf4a32fe1a'),
        sponsorName: 'Aaron Freeman',
        role: 'sponsor',
        isPrimary: true,
        chamber: 'senate',
        sourceKey: 'sponsor:ocd-person/b5e2b0b8-ae2a-4852-9c40-c9bf4a32fe1a',
      },
      {
        legislatorId: recordedLegislatorId('ocd-person/ba72879f-42bd-4735-a3e0-d5edd0358f98'),
        sponsorName: 'Fady Qaddoura',
        role: 'cosponsor',
        isPrimary: false,
        chamber: 'senate',
        sourceKey: 'cosponsor:ocd-person/ba72879f-42bd-4735-a3e0-d5edd0358f98',
      },
    ]);
  });

  it('mirrors the rule for a Senate bill (SB 164: sponsor Julie Olthoff sits in the House)', () => {
    const olthoff = bundleOf(sb164).sponsorships.find((row) => row.sponsorName === 'Julie Olthoff');
    expect(olthoff).toMatchObject({ role: 'sponsor', chamber: 'house' });
    const spencer = bundleOf(sb164).sponsorships.find((row) => row.sponsorName === 'Mark Spencer');
    expect(spencer).toMatchObject({ role: 'author', chamber: 'senate' });
  });

  it("resolves a sponsor without a person id by name within the role's chamber (synthetic)", () => {
    const sponsorships = hb1065.sponsorships.map((sponsorship) =>
      sponsorship.name === 'Harold Slager' ? { ...sponsorship, personId: null } : sponsorship,
    );
    const slager = bundleOf({ ...hb1065, sponsorships }).sponsorships.find(
      (row) => row.sponsorName === 'Harold Slager',
    );
    // 'Harold Slager' is one of Hal Slager's curated other_names.
    expect(slager).toMatchObject({
      legislatorId: recordedLegislatorId('ocd-person/b71e9f3a-2c59-4e18-80e6-da0a7cc51648'),
      sourceKey: 'author:ocd-person/b71e9f3a-2c59-4e18-80e6-da0a7cc51648',
    });
  });

  it('keeps an unresolvable sponsor with a name key, counted (synthetic name)', () => {
    const sponsorships = [
      ...hb1065.sponsorships,
      {
        name: 'Pat Nobody',
        classification: 'cosponsor',
        primary: false,
        entityType: 'person',
        personId: null,
      },
    ];
    const bundle = bundleOf({ ...hb1065, sponsorships });
    expect(bundle.sponsorships.at(-1)).toMatchObject({
      legislatorId: null,
      sourceKey: 'cosponsor:name:pat nobody',
      chamber: 'senate',
    });
    expect(bundle.unresolvedSponsorships).toBe(1);
    expect(bundle.issues).toContainEqual({
      kind: 'unresolved-sponsor',
      detail: 'HB 1065: Pat Nobody (no-match)',
    });
  });

  it('reports a sponsor with an id the directory lacks for hydration (synthetic: the former member)', () => {
    const sponsorships = [
      ...hb1065.sponsorships,
      {
        name: 'Andy Zay',
        classification: 'cosponsor',
        primary: false,
        entityType: 'person',
        personId: RECORDED_FORMER_MEMBER_ID,
      },
    ];
    const bundle = bundleOf({ ...hb1065, sponsorships });
    expect(bundle.sponsorships.at(-1)).toMatchObject({
      legislatorId: null,
      sourceKey: `cosponsor:${RECORDED_FORMER_MEMBER_ID}`,
    });
    expect(bundle.referencedPersonIds).toEqual([RECORDED_FORMER_MEMBER_ID]);
  });

  it('keeps an unknown role with a null chamber and an issue (synthetic)', () => {
    const [author] = hb1065.sponsorships;
    if (author === undefined) {
      throw new Error('fixture lost sponsorships');
    }
    const bundle = bundleOf({
      ...hb1065,
      sponsorships: [{ ...author, classification: 'sponsor-emeritus' }],
    });
    expect(bundle.sponsorships).toEqual([
      expect.objectContaining({ role: 'sponsor-emeritus', chamber: null }),
    ]);
    expect(bundle.issues).toEqual([
      { kind: 'unknown-sponsorship-role', detail: 'HB 1065: sponsor-emeritus' },
    ]);
  });

  it('drops a repeated sponsorship key with an issue (synthetic)', () => {
    const [author] = hb1065.sponsorships;
    if (author === undefined) {
      throw new Error('fixture lost sponsorships');
    }
    const bundle = bundleOf({ ...hb1065, sponsorships: [author, author] });
    expect(bundle.sponsorships).toHaveLength(1);
    expect(bundle.issues).toEqual([
      {
        kind: 'duplicate-sponsorship-dropped',
        detail: 'HB 1065: author:ocd-person/b71e9f3a-2c59-4e18-80e6-da0a7cc51648',
      },
    ]);
  });
});

describe('mapBillRecord: actions', () => {
  it('keys actions by their upstream order, in order', () => {
    const { actions } = bundleOf(hb1065);
    expect(actions).toHaveLength(24);
    expect(actions[0]).toEqual({
      sequence: 0,
      actedOn: '2025-12-05',
      actedAt: null,
      chamber: 'house',
      description: 'Authored by Representative Slager',
      classification: [],
      sourceKey: 'order:0',
      raw: hb1065.actions[0]?.raw,
    });
    expect(actions.map((action) => action.sequence)).toEqual(
      [...actions.map((action) => action.sequence)].sort((a, b) => a - b),
    );
    expect(actions.find((action) => action.description.includes('Roll Call 231'))).toMatchObject({
      chamber: 'senate',
      actedOn: '2026-02-24',
    });
  });

  it("gives executive actions no chamber (SB 164: 'Signed by the Governor')", () => {
    const signed = bundleOf(sb164).actions.find(
      (action) => action.description === 'Signed by the Governor',
    );
    expect(signed).toMatchObject({ sequence: 22, chamber: null, sourceKey: 'order:22' });
  });

  it('sorts actions that arrive out of order (synthetic: reversed)', () => {
    const { actions } = bundleOf({ ...hb1065, actions: [...hb1065.actions].reverse() });
    expect(actions[0]?.sourceKey).toBe('order:0');
    expect(actions.at(-1)?.sourceKey).toBe('order:23');
  });
});

describe('mapBillRecord: versions', () => {
  it('keys versions by IGA print name and orders them by print number (HB 1065)', () => {
    expect(bundleOf(hb1065).versions).toEqual(
      [
        ['HB1065.01.INTR', 'Introduced House Bill (H)'],
        ['HB1065.02.COMH', 'House Bill (H)'],
        ['HB1065.03.ENGH', 'Engrossed House Bill (S)'],
        ['HB1065.04.COMS', 'House Bill (S)'],
        ['HB1065.05.ENGS', 'Engrossed House Bill (H)'],
      ].map(([sourceKey, name], index) => {
        const url = `https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/${sourceKey}.pdf`;
        return {
          sequence: index + 1,
          sourceKey,
          name,
          publishedOn: null,
          links: [{ media_type: 'application/pdf', url }],
          textUrl: url,
        };
      }),
    );
  });

  it('keys a version with two links by its lowest print, whatever the link order (HB 1032, SB 246)', () => {
    const hb1032Versions = bundleOf(hb1032).versions;
    expect(hb1032Versions.map((version) => version.sourceKey)).toEqual([
      'HB1032.01.INTR',
      'HB1032.02.COMH',
    ]);
    expect(hb1032Versions[1]?.links).toHaveLength(2);
    // Upstream lists SB 246's 'Senate Bill (H)' links as 03.COMH, then 02.COMS.
    const sb246Versions = bundleOf(pageRecord('session-1', 'SB 246')).versions;
    const twoLinks = sb246Versions.find((version) => version.links.length === 2);
    expect(twoLinks?.sourceKey).toBe('SB0246.02.COMS');
    expect(twoLinks?.links.map((link) => link.url.split('/').at(-1))).toEqual([
      'SB0246.03.COMH.pdf',
      'SB0246.02.COMS.pdf',
    ]);
  });

  it('keeps the key when the links of a version arrive in the other order (synthetic)', () => {
    const versions = hb1032.versions.map((version) => ({
      ...version,
      links: [...version.links].reverse(),
    }));
    expect(bundleOf({ ...hb1032, versions }).versions.map((version) => version.sourceKey)).toEqual([
      'HB1032.01.INTR',
      'HB1032.02.COMH',
    ]);
  });

  it('falls back to note and date, with #2 for a repeat and an issue each (synthetic: no PDF links)', () => {
    const versions = [
      { note: 'Introduced House Bill (H)', date: '', links: [] },
      { note: 'Introduced House Bill (H)', date: '', links: [] },
    ];
    const bundle = bundleOf({ ...hb1065, versions });
    expect(
      bundle.versions.map((version) => [version.sequence, version.sourceKey, version.textUrl]),
    ).toEqual([
      [1, 'note:Introduced House Bill (H)|date:', null],
      [2, 'note:Introduced House Bill (H)|date:#2', null],
    ]);
    expect(bundle.issues.filter((issue) => issue.kind === 'version-key-fallback')).toHaveLength(2);
  });

  it('dates a version when upstream gives a date (synthetic)', () => {
    const [first, ...rest] = hb1065.versions;
    if (first === undefined) {
      throw new Error('fixture lost versions');
    }
    const bundle = bundleOf({ ...hb1065, versions: [{ ...first, date: '2026-01-06' }, ...rest] });
    expect(bundle.versions.find((version) => version.publishedOn !== null)?.publishedOn).toBe(
      '2026-01-06',
    );
  });
});

describe('mapBillRecord: votes', () => {
  it('maps the vote set with natural keys (HB 1065)', () => {
    const bundle = bundleOf(hb1065);
    expect(bundle.votes?.map((vote) => vote.vote.sourceId)).toEqual([
      'in:2026:senate:rc:231',
      'in:2026:house:rc:168',
    ]);
    expect(bundle.motionKindBases).toEqual(['motion-text', 'motion-text']);
    expect(bundle.referencedPersonIds).toEqual([]);
  });

  it('carries votes null when the source gave no vote set', () => {
    expect(bundleOf({ ...hb1065, votes: null }).votes).toBeNull();
  });

  it('reads concurrence and conference votes from the roll-call action (SB 246, SB 179)', () => {
    const sb246 = bundleOf(pageRecord('session-1', 'SB 246'));
    expect(
      sb246.votes?.find((vote) => vote.vote.sourceId === 'in:2026:senate:rc:286')?.vote.motionKind,
    ).toBe('concurrence');
    const sb179 = bundleOf(pageRecord('updated-since', 'SB 179'));
    expect(
      sb179.votes?.map((vote) => `${vote.vote.sourceId} ${vote.vote.motionKind}`).sort(),
    ).toEqual([
      'in:2026:house:rc:345 passage',
      'in:2026:house:rc:428 conference_report',
      'in:2026:senate:rc:321 conference_report',
      'in:2026:senate:rc:99 passage',
    ]);
    expect(sb179.motionKindBases.filter((basis) => basis === 'roll-call-action')).toHaveLength(2);
  });

  it('reports the former member of HB 1032 for hydration', () => {
    const bundle = bundleOf(hb1032);
    expect(bundle.referencedPersonIds).toEqual([RECORDED_FORMER_MEMBER_ID]);
    expect(bundle.unresolvedVoterNames).toEqual([{ name: 'Zay', chamber: 'senate' }]);
  });

  it('drops an identical duplicate vote event with an issue (synthetic)', () => {
    const [first] = hb1065.votes ?? [];
    if (first === undefined) {
      throw new Error('fixture lost votes');
    }
    const bundle = bundleOf({ ...hb1065, votes: [first, first] });
    expect(bundle.votes).toHaveLength(1);
    expect(bundle.issues).toContainEqual({
      kind: 'duplicate-vote-dropped',
      detail: 'HB 1065: in:2026:senate:rc:231',
    });
  });

  it('fails on two different vote events with one key (synthetic)', () => {
    const [first] = hb1065.votes ?? [];
    if (first === undefined) {
      throw new Error('fixture lost votes');
    }
    expect(failureKind({ ...hb1065, votes: [first, { ...first, result: 'fail' }] })).toBe(
      'conflicting-duplicate-vote',
    );
  });
});

describe('mapBillRecord: API and bulk records of one bill map to the same rows (AC3)', () => {
  const entries = readZipArchive(new Uint8Array(readFileSync(BULK_TRIMMED_ARCHIVE_PATH)));
  const tables = entries.ok ? readBulkCsvArchive(entries.value) : null;
  const bulkRecords = tables?.ok === true ? assembleBulkBillRecords(tables.value).records : [];

  function comparable(bundle: BillBundle): unknown {
    const {
      raw: _raw,
      sourceUpdatedAt: _updated,
      detailFetchedAt: _fetched,
      ...bill
    } = bundle.bill;
    const byKey = <T>(rows: readonly T[], key: (row: T) => string): T[] =>
      [...rows].sort((left, right) =>
        key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0,
      );
    return {
      bill,
      sponsorships: byKey(bundle.sponsorships, (row) => row.sourceKey),
      actions: bundle.actions.map(({ raw: _actionRaw, ...action }) => action),
      versions: bundle.versions,
      votes: byKey(bundle.votes ?? [], (row) => row.vote.sourceId).map(({ vote, positions }) => {
        const { raw: _voteRaw, ...voteRow } = vote;
        return { vote: voteRow, positions: byKey(positions, (row) => row.voterKey) };
      }),
      digest: bundle.digest,
      referencedPersonIds: [...bundle.referencedPersonIds].sort(),
      issues: byKey(bundle.issues, (issue) => `${issue.kind} ${issue.detail}`),
    };
  }

  it('reads the three bills from the trimmed real export', () => {
    expect(bulkRecords.map((record) => record.identifier)).toEqual([
      'HB 1032',
      'HB 1065',
      'SB 164',
    ]);
  });

  it.each(RECORDED_BILL_IDENTIFIERS)('%s', (identifier) => {
    const api = apiRecord(identifier);
    const bulk = bulkRecords.find((record) => record.openstatesBillId === api.openstatesBillId);
    if (bulk === undefined) {
      throw new Error(`bulk fixture lacks ${identifier}`);
    }
    const fromApi = bundleOf(api);
    const fromBulk = bundleOf(bulk);
    expect(comparable(fromBulk)).toEqual(comparable(fromApi));
    // Only these differ: the payload, and the timestamps each adapter knows.
    expect(fromBulk.bill.raw).toMatchObject({ adapter: 'openstates-bulk-csv-2' });
    expect(fromBulk.bill.sourceUpdatedAt).toEqual(new Date('2026-09-27T23:05:57.623Z'));
    expect(fromBulk.bill.detailFetchedAt).toEqual(new Date('2026-09-27T23:05:57.623Z'));
  });
});

describe('mapBillRecord: the LSA digest (M2-11)', () => {
  const pages: readonly RecordedBillsPage[] = [
    'identifiers',
    'updated-since',
    'action-since',
    'session-1',
    'session-2',
  ];
  const recorded = pages.flatMap((page) =>
    recordedBills(page).map((bill) => toBillRecordFromApi(bill, RECORDED_AT)),
  );

  it('maps a digest for each of the 12 distinct recorded bills, titled by the bill', () => {
    const digestsByBill = new Map(
      recorded.map((record) => [record.identifier, bundleOf(record).digest]),
    );
    expect([...digestsByBill.keys()].sort()).toEqual(
      [
        'HB 1032',
        'HB 1065',
        'HB 1073',
        'HB 1108',
        'HB 1221',
        'SB 164',
        'SB 172',
        'SB 179',
        'SB 2',
        'SB 246',
        'SB 67',
        'SB 80',
      ].sort(),
    );
    for (const record of recorded) {
      const digest = digestsByBill.get(record.identifier);
      expect(digest?.kind, record.identifier).toBe('digest');
      expect(digest).toMatchObject({ headline: record.title.trim() });
    }
  });

  it.each([
    ['HB 1001', 'digest'],
    ['HB 1273', 'digest'],
    ['SB 40', 'absent'],
    ['HR 1', 'digest'],
    ['HR 15', 'absent'],
    ['HCR 16', 'digest'],
  ] as const satisfies readonly (readonly [
    (typeof RECORDED_DIGEST_EDGE_IDENTIFIERS)[number],
    string,
  ])[])('%s → %s', (identifier, kind) => {
    const bundle = bundleOf(toBillRecordFromApi(recordedDigestEdgeBill(identifier), RECORDED_AT));
    expect(bundle.digest.kind).toBe(kind);
    expect(bundle.issues.filter((issue) => issue.kind.includes('digest'))).toEqual([]);
  });

  it('reports digest issues with the bill identifier and never the text', () => {
    const [digest] = hb1065.abstracts ?? [];
    if (digest === undefined) {
      throw new Error('fixture lost HB 1065 abstract');
    }
    const bundle = bundleOf({
      ...hb1065,
      abstracts: [digest, { abstract: `${digest.abstract} Other.`, note: 'Digest' }],
    });
    expect(bundle.digest).toEqual({ kind: 'not-provided' });
    expect(bundle.issues.filter((issue) => issue.kind === 'digest-ambiguous')).toEqual([
      { kind: 'digest-ambiguous', detail: 'HB 1065: 2 different digests' },
    ]);
  });

  it('leaves the digest not provided when the record carries no abstracts', () => {
    expect(bundleOf({ ...hb1065, abstracts: null }).digest).toEqual({ kind: 'not-provided' });
  });
});

describe('mapBillRecord: the latest action is the newest live action (M2-18 U1, recorded HB 1001)', () => {
  // Recorded HB 1001 (2026): actions by `order` end with "Signed by the President Pro Tempore"
  // (2026-02-27, order 25), but orders 22 and 24 are dated 2026-03-04.
  const record = toBillRecordFromApi(recordedDigestEdgeBill('HB 1001'), RECORDED_AT);
  const bundle = bundleOf(record);

  it('the newest date wins over the last order; a same-day tie takes the higher order', () => {
    const lastByOrder = bundle.actions.at(-1);
    expect(lastByOrder).toMatchObject({ sequence: 25, actedOn: '2026-02-27' });
    expect(bundle.bill.latestActionOn).toBe('2026-03-04');
    expect(bundle.bill.latestActionText).toBe('Signed by the Governor');
  });

  it('introducedOn keeps the first action by order', () => {
    expect(bundle.bill.introducedOn).toBe(bundle.actions[0]?.actedOn);
  });

  it('with the newest action dropped upstream, the next newest is latest', () => {
    const withoutGovernor = {
      ...record,
      actions: record.actions.filter((action) => action.order !== 24),
    };
    const reduced = bundleOf(withoutGovernor);
    expect(reduced.bill.latestActionOn).toBe('2026-03-04');
    expect(reduced.bill.latestActionText).toBe('Public Law 73');
  });

  it('a bill without actions has no latest action', () => {
    const bare = bundleOf({ ...record, actions: [] });
    expect(bare.bill.latestActionOn).toBeNull();
    expect(bare.bill.latestActionText).toBeNull();
  });
});
