/**
 * A small, coherent world for read-model and page-build integration tests (design §10.4), on top of
 * `seedAll`'s districts and sessions (call seedAll first). People, bills and votes are synthetic
 * (geo's roster precedent); every jsonb boundary value (raw sponsors, cosponsors, tie-break,
 * documents, links, summary `structured`) is copied from the recorded fixtures, never invented.
 * Removals go through the loaders, as ingest does.
 */
import type { DatabaseExecutor, VoteDocument } from '@just-us/db';
import {
  findDistrictId,
  findSessionId,
  insertTestBill,
  insertTestLegislator,
  insertTestSummary,
  insertTestTerm,
  insertTestVote,
  removeTestTerm,
  removeTestVote,
  replaceTestBillActions,
  replaceTestBillVersions,
  replaceTestSponsorships,
  replaceTestVotePositions,
  type TestBillVersionInput,
} from '@just-us/db/testing';
import { z } from 'zod';
import type { BillRouteKey, VoteSourceKey } from '../server/read-models/route-keys.js';
import { loadStoredJson } from './read-model-fixtures.js';

const recordedSponsorEntrySchema = z.object({
  why: z.string(),
  sponsor: z.object({ bioguideId: z.string() }).loose(),
  cosponsors: z.unknown(),
});
const recordedLinksSchema = z.array(z.object({ media_type: z.string(), url: z.string() }));
const recordedDocumentsSchema = z.array(
  z.object({ type: z.string(), number: z.string().nullable(), title: z.string().nullable() }),
);

/** The recorded jsonb values the scenario copies. */
function loadRecordedValues() {
  const sponsors = loadStoredJson('bill-raw-sponsors.json', 'sponsors');
  const pick = (why: string) => {
    const entry = Object.values(sponsors)
      .map((value) => recordedSponsorEntrySchema.parse(value))
      .find((candidate) => candidate.why === why);
    if (entry === undefined) {
      throw new Error(`bill-raw-sponsors.json has no ${why} entry`);
    }
    return entry;
  };
  const named = (slug: string) => recordedSponsorEntrySchema.parse(sponsors[slug]);
  const links = loadStoredJson('bill-version-links.json', 'links');
  const documents = loadStoredJson('vote-documents.json', 'documents');
  const structured = loadStoredJson('summary-structured.json', 'structured');
  const tieBreakers = loadStoredJson('senate-tie-breakers.json', 'tieBreakers');
  const listings = loadStoredJson('bill-listing-raw.json', 'listings');
  const crsStructured = z.object({ actionDate: z.string() }).loose().parse(structured['crs']);
  return {
    indianaMemberSponsor: pick('indiana-member').sponsor,
    nonIndianaSenatorSponsor: named('s-68-119').sponsor,
    recordedCosponsors: named('hr-845-119').cosponsors,
    federalLinks: recordedLinksSchema.parse(links['hconres-107-119 ih']),
    indianaLinks: recordedLinksSchema.parse(links['hb-1001-2026 HB1001.01.INTR']),
    /** Three whole entries of the recorded 107-document en bloc vote. */
    enBlocDocuments: recordedDocumentsSchema
      .parse(documents['senate_gov 119-1-00546'])
      .slice(0, 3) satisfies readonly VoteDocument[],
    crsStructured,
    lsaStructured: structured['lsa'],
    yeaTieBreaker: tieBreakers['119-2-00009'],
    /** A Congress.gov /bill listing item: what raw holds before the detail fetch. */
    listingRaw: z.object({ title: z.string() }).loose().parse(listings['s-3257-119']),
  };
}

/** Slugs of the scenario's legislators. */
export const SCENARIO_LEGISLATOR_SLUGS = {
  /** congress_gov; source_id is the recorded Indiana-member bioguide id; House, IN-CD-07. */
  federalRepresentative: 'test-representative-cd-07',
  /** congress_gov; IN-US-SEN. */
  federalSenator: 'test-senator-class-i',
  /** Indiana Senate, IN-SD-46. */
  stateSenator: 'test-state-senator-sd-46',
  /** Indiana House, IN-HD-97; positioned on an Indiana Senate vote (the cross-chamber case). */
  stateRepresentative: 'test-state-representative-hd-97',
  /** Inactive, no terms, one position. */
  inactiveLegislator: 'test-former-member',
  /** Its only term is removed; its only position is removed. */
  removedTermLegislator: 'test-removed-term',
  /** A closed House term followed by an open Senate term. */
  closedThenOpenLegislator: 'test-closed-then-open',
  /**
   * congress_gov; House, IN-CD-04. Terms 2019-2021, then 2023, 2025 and 2027 back to back (M2-23):
   * "In this seat since" is 2023-01-03 on any build date (the chain; the 2019 term is past a gap).
   */
  reelectedFederalRepresentative: 'test-representative-cd-04',
} as const;

/**
 * The CD-04 member's terms as [start_on, end_on]: an earlier stretch, a gap (2021-01-03 to
 * 2023-01-02 not held), then the 118th, the 119th (closed as the 120th ingest closes it) and the 120th.
 */
const REELECTED_FEDERAL_REPRESENTATIVE_TERMS = [
  ['2019-01-03', '2021-01-02'],
  ['2023-01-03', '2025-01-02'],
  ['2025-01-03', '2027-01-02'],
  ['2027-01-03', null],
] as const satisfies ReadonlyArray<readonly [string, string | null]>;

/** Slugs of the scenario's bills. */
export const SCENARIO_BILL_SLUGS = {
  /** Every bill-page case: raw sponsor, summaries of every kind, removed children, withdrawn cosponsor. */
  federalHouseBill: 'hr-5-119',
  /** Non-Indiana raw sponsor, no `cosponsors` key. */
  federalSenateBill: 's-7-119',
  /** LSA digest, all four roles, one unresolved. */
  indianaHouseBill: 'hb-1001-2026',
  /** A second authored bill, so one legislator has two rows in a role. */
  indianaSecondBill: 'hb-1002-2026',
  /** No versions, sponsorships, actions or roll calls. */
  indianaEmptyBill: 'sjr-1-2026',
  /** Discovered from the recorded /bill listing, detail not fetched yet: raw has no sponsors. */
  federalPendingBill: 's-3257-119',
} as const;

/** When the scenario's fetched bills had their detail fetched. */
export const SCENARIO_DETAIL_FETCHED_AT = new Date('2026-09-27T12:00:00.000Z');

/** Natural keys of the scenario's votes. */
export const SCENARIO_VOTE_KEYS = {
  /** On the federal House bill; 2 positions against chamber-wide counts 430/0. */
  houseVote: { source: 'congress_gov', sourceId: '119-1-17' },
  /** No bill; the recorded tie-break and documents. */
  senateVote: { source: 'senate_gov', sourceId: '119-2-00031' },
  /** Indiana Senate on the Indiana House bill; one removed position. */
  indianaSenateVote: { source: 'openstates', sourceId: 'in:2026:senate:rc:40' },
  /** Removed (with its positions). */
  removedVote: { source: 'openstates', sourceId: 'in:2026:house:rc:5' },
} as const satisfies Record<string, VoteSourceKey>;

/** The route keys of the scenario's bills, for assertions. */
export const SCENARIO_BILL_ROUTE_KEYS = {
  federalHouseBill: { level: 'federal', sessionIdentifier: '119', billType: 'hr', number: 5 },
  indianaHouseBill: { level: 'state', sessionIdentifier: '2026', billType: 'hb', number: 1001 },
} as const satisfies Record<string, BillRouteKey>;

/** CRS action dates on the federal House bill's live versions (rh is the latest, so best). */
export const SCENARIO_CRS_ACTION_DATES = {
  ih: '2025-01-03',
  rh: '2025-06-01',
  /** On the removed version: never a candidate. */
  eh: '2026-01-01',
  /** A non-current row on ih: never a candidate. */
  ihSuperseded: '2025-12-01',
} as const;

/** The bioguide id the federal representative shares with the recorded raw sponsor. */
export interface ReadModelScenario {
  readonly legislatorIds: Readonly<Record<keyof typeof SCENARIO_LEGISLATOR_SLUGS, string>>;
  readonly billIds: Readonly<Record<keyof typeof SCENARIO_BILL_SLUGS, string>>;
  readonly voteIds: Readonly<Record<keyof typeof SCENARIO_VOTE_KEYS, string>>;
  readonly federalRepresentativeBioguideId: string;
}

const FEDERAL_HOUSE_BILL_VERSIONS: readonly TestBillVersionInput[] = [
  { sourceKey: 'ih', sequence: 1, name: 'Introduced in House', publishedOn: '2025-01-03' },
  { sourceKey: 'rh', sequence: 2, name: 'Reported in House', publishedOn: '2025-06-01' },
  { sourceKey: 'eh', sequence: 3, name: 'Engrossed in House', publishedOn: '2026-01-01' },
  { sourceKey: 'rs', sequence: 4, name: 'Reported in Senate', publishedOn: '2026-02-01' },
  { sourceKey: 'es', sequence: 5, name: 'Engrossed in Senate', publishedOn: '2026-03-01' },
];

/** Inserts the scenario; returns every id. Call after seedAll. */
export async function insertReadModelScenario(db: DatabaseExecutor): Promise<ReadModelScenario> {
  const recorded = loadRecordedValues();
  const slugs = SCENARIO_LEGISLATOR_SLUGS;
  const federalSession = await findSessionId(db, 'federal', '119');
  const indianaSession = await findSessionId(db, 'state', '2026');

  // Legislators and terms.
  const federalRepresentative = await insertTestLegislator(db, {
    slug: slugs.federalRepresentative,
    displayName: 'Test Representative CD-07',
    givenName: 'Test',
    familyName: 'Representative',
    level: 'federal',
    party: 'Democratic',
    source: 'congress_gov',
    sourceId: recorded.indianaMemberSponsor.bioguideId,
    websiteUrl: 'https://example.invalid/representative',
  });
  await insertTestTerm(db, {
    legislatorId: federalRepresentative,
    districtId: await findDistrictId(db, 'IN-CD-07'),
    chamber: 'house',
    startOn: '2025-01-03',
    party: 'Democratic',
  });
  const federalSenator = await insertTestLegislator(db, {
    slug: slugs.federalSenator,
    displayName: 'Test Senator Class I',
    level: 'federal',
    party: 'Republican',
    source: 'congress_gov',
    sourceId: 'test:senator-class-i',
  });
  await insertTestTerm(db, {
    legislatorId: federalSenator,
    districtId: await findDistrictId(db, 'IN-US-SEN'),
    chamber: 'senate',
    startOn: '2025-01-03',
    party: 'Republican',
  });
  const stateSenator = await insertTestLegislator(db, {
    slug: slugs.stateSenator,
    displayName: 'Test State Senator SD-46',
    givenName: 'Test',
    familyName: 'Senator',
    level: 'state',
    party: 'Democratic',
    source: 'openstates',
  });
  await insertTestTerm(db, {
    legislatorId: stateSenator,
    districtId: await findDistrictId(db, 'IN-SD-46'),
    chamber: 'senate',
    startOn: '2022-11-09',
    party: 'Democratic',
    // M2-21: a published start (Open States' role date); the page keeps the seat-date note.
    startSource: 'published',
  });
  const stateRepresentative = await insertTestLegislator(db, {
    slug: slugs.stateRepresentative,
    displayName: 'Test State Representative HD-97',
    level: 'state',
    party: 'Democratic',
    source: 'openstates',
  });
  await insertTestTerm(db, {
    legislatorId: stateRepresentative,
    districtId: await findDistrictId(db, 'IN-HD-97'),
    chamber: 'house',
    startOn: '2024-11-06',
    party: 'Democratic',
  });
  const inactiveLegislator = await insertTestLegislator(db, {
    slug: slugs.inactiveLegislator,
    displayName: 'Test Former Member',
    level: 'state',
    party: 'Republican',
    isActive: false,
    source: 'openstates',
  });
  const removedTermLegislator = await insertTestLegislator(db, {
    slug: slugs.removedTermLegislator,
    displayName: 'Test Removed Term',
    level: 'state',
    party: 'Republican',
    source: 'openstates',
  });
  const removedTerm = await insertTestTerm(db, {
    legislatorId: removedTermLegislator,
    districtId: await findDistrictId(db, 'IN-HD-10'),
    chamber: 'house',
    startOn: '2024-11-06',
    party: 'Republican',
  });
  await removeTestTerm(db, removedTerm);
  const closedThenOpenLegislator = await insertTestLegislator(db, {
    slug: slugs.closedThenOpenLegislator,
    displayName: 'Test Closed Then Open',
    level: 'state',
    party: 'Republican',
    source: 'openstates',
  });
  await insertTestTerm(db, {
    legislatorId: closedThenOpenLegislator,
    districtId: await findDistrictId(db, 'IN-HD-20'),
    chamber: 'house',
    startOn: '2020-11-04',
    endOn: '2022-11-08',
    party: 'Independent',
  });
  await insertTestTerm(db, {
    legislatorId: closedThenOpenLegislator,
    districtId: await findDistrictId(db, 'IN-SD-20'),
    chamber: 'senate',
    startOn: '2022-11-09',
    party: 'Republican',
  });
  const reelectedFederalRepresentative = await insertTestLegislator(db, {
    slug: slugs.reelectedFederalRepresentative,
    displayName: 'Test Representative CD-04',
    level: 'federal',
    party: 'Republican',
    source: 'congress_gov',
    sourceId: 'test:representative-cd-04',
  });
  const cd04 = await findDistrictId(db, 'IN-CD-04');
  // Closed the way the federal loader closes a term when the next Congress loads (end = next start - 1).
  // A 2022-cycle district for 2019 dates is a test simplification; production rows come from the loader.
  for (const [startOn, endOn] of REELECTED_FEDERAL_REPRESENTATIVE_TERMS) {
    await insertTestTerm(db, {
      legislatorId: reelectedFederalRepresentative,
      districtId: cd04,
      chamber: 'house',
      startOn,
      endOn,
      party: 'Republican',
    });
  }

  // The federal House bill.
  const federalHouseBill = await insertTestBill(db, {
    sessionId: federalSession,
    level: 'federal',
    chamber: 'house',
    billType: 'hr',
    number: 5,
    identifier: 'H.R. 5',
    slug: SCENARIO_BILL_SLUGS.federalHouseBill,
    detailFetchedAt: SCENARIO_DETAIL_FETCHED_AT,
    title: 'Test Federal House Bill',
    officialTitle: 'To test the read models.',
    introducedOn: '2025-01-03',
    latestActionOn: '2026-03-01',
    latestActionText: 'Passed Senate with an amendment.',
    sourceUrl: 'https://www.congress.gov/bill/119th-congress/house-bill/5',
    raw: { sponsors: [recorded.indianaMemberSponsor], cosponsors: recorded.recordedCosponsors },
  });
  const versionIds = await replaceTestBillVersions(
    db,
    federalHouseBill,
    FEDERAL_HOUSE_BILL_VERSIONS.map((version) =>
      version.sourceKey === 'ih' ? { ...version, links: recorded.federalLinks } : version,
    ),
  );
  const versionId = (sourceKey: string): string => {
    const id = versionIds.get(sourceKey);
    if (id === undefined) {
      throw new Error(`scenario version ${sourceKey} was not inserted`);
    }
    return id;
  };
  const crs = (actionDate: string) => ({ ...recorded.crsStructured, actionDate });
  await insertTestSummary(db, {
    billVersionId: versionId('ih'),
    generator: 'crs',
    headline: 'Introduced in House',
    bodyMarkdown: 'The introduced text summary.',
    structured: crs(SCENARIO_CRS_ACTION_DATES.ih),
  });
  await insertTestSummary(db, {
    billVersionId: versionId('ih'),
    generator: 'crs',
    headline: 'Superseded',
    bodyMarkdown: 'A superseded summary.',
    structured: crs(SCENARIO_CRS_ACTION_DATES.ihSuperseded),
    isCurrent: false,
  });
  await insertTestSummary(db, {
    billVersionId: versionId('rh'),
    generator: 'crs',
    headline: 'Reported in House',
    bodyMarkdown: 'The reported text summary.',
    structured: crs(SCENARIO_CRS_ACTION_DATES.rh),
  });
  await insertTestSummary(db, {
    billVersionId: versionId('eh'),
    generator: 'crs',
    headline: 'Engrossed in House',
    bodyMarkdown: 'A summary on a version that is later removed.',
    structured: crs(SCENARIO_CRS_ACTION_DATES.eh),
  });
  await insertTestSummary(db, {
    billVersionId: versionId('rs'),
    generator: 'llm',
    headline: 'Generated',
    bodyMarkdown: 'Generated text must never be a candidate.',
    model: 'claude-test',
    promptVersion: 'test-1',
    reviewStatus: 'approved',
  });
  await insertTestSummary(db, {
    billVersionId: versionId('es'),
    generator: 'human',
    headline: 'Human-written',
    bodyMarkdown: 'Human text is not official text.',
    reviewStatus: 'approved',
  });
  // The engrossed version vanishes from the source: removed, its summary stays attached.
  await replaceTestBillVersions(
    db,
    federalHouseBill,
    FEDERAL_HOUSE_BILL_VERSIONS.filter((version) => version.sourceKey !== 'eh').map((version) =>
      version.sourceKey === 'ih' ? { ...version, links: recorded.federalLinks } : version,
    ),
  );
  const federalActions = [
    {
      sourceKey: 'a1',
      sequence: 1,
      actedOn: '2025-01-03',
      description: 'Introduced in House',
      chamber: 'house' as const,
    },
    {
      sourceKey: 'a2',
      sequence: 2,
      actedOn: '2025-03-01',
      description: 'Passed House',
      chamber: 'house' as const,
      actedAt: new Date('2025-03-01T20:15:00.000Z'),
    },
    {
      sourceKey: 'a3',
      sequence: 3,
      actedOn: '2026-03-01',
      description: 'Passed Senate with an amendment.',
      chamber: 'senate' as const,
    },
  ];
  await replaceTestBillActions(db, federalHouseBill, federalActions);
  await replaceTestBillActions(db, federalHouseBill, federalActions.slice(0, 2));
  const federalSponsorships = [
    {
      sourceKey: 'sponsor',
      legislatorId: federalRepresentative,
      sponsorName: 'Rep. Test Representative',
      role: 'sponsor',
      isPrimary: true,
      sponsoredOn: '2025-01-03',
    },
    {
      sourceKey: 'cosponsor:unresolved',
      legislatorId: null,
      sponsorName: 'Rep. Unresolved Name',
      role: 'cosponsor',
      isPrimary: false,
      sponsoredOn: '2025-01-03',
      isOriginalCosponsor: true,
    },
    {
      sourceKey: 'cosponsor:withdrawn',
      legislatorId: federalSenator,
      sponsorName: 'Sen. Test Senator',
      role: 'cosponsor',
      isPrimary: false,
      sponsoredOn: '2025-02-01',
      withdrawnOn: '2025-04-01',
      isOriginalCosponsor: false,
    },
    {
      sourceKey: 'cosponsor:removed',
      legislatorId: stateSenator,
      sponsorName: 'Removed Cosponsor',
      role: 'cosponsor',
      isPrimary: false,
      sponsoredOn: '2025-02-02',
    },
  ];
  await replaceTestSponsorships(db, federalHouseBill, federalSponsorships);
  await replaceTestSponsorships(db, federalHouseBill, federalSponsorships.slice(0, 3));

  // The federal Senate bill: a non-Indiana raw sponsor, no cosponsors key.
  const federalSenateBill = await insertTestBill(db, {
    sessionId: federalSession,
    level: 'federal',
    chamber: 'senate',
    billType: 's',
    number: 7,
    identifier: 'S. 7',
    slug: SCENARIO_BILL_SLUGS.federalSenateBill,
    detailFetchedAt: SCENARIO_DETAIL_FETCHED_AT,
    title: 'Test Federal Senate Bill',
    introducedOn: '2025-02-10',
    latestActionOn: '2025-02-10',
    latestActionText: 'Read twice and referred.',
    raw: { sponsors: [recorded.nonIndianaSenatorSponsor] },
  });
  await replaceTestSponsorships(db, federalSenateBill, [
    {
      sourceKey: 'cosponsor',
      legislatorId: federalSenator,
      sponsorName: 'Sen. Test Senator',
      role: 'cosponsor',
      isPrimary: false,
      sponsoredOn: '2025-02-10',
    },
  ]);

  // Indiana bills.
  const indianaHouseBill = await insertTestBill(db, {
    sessionId: indianaSession,
    level: 'state',
    chamber: 'house',
    billType: 'hb',
    number: 1001,
    identifier: 'HB 1001',
    slug: SCENARIO_BILL_SLUGS.indianaHouseBill,
    detailFetchedAt: SCENARIO_DETAIL_FETCHED_AT,
    title: 'Test Indiana House Bill',
    introducedOn: '2026-01-06',
    latestActionOn: '2026-02-10',
    latestActionText: 'Third reading: passed.',
    sourceUrl: 'https://iga.in.gov/legislative/2026/bills/house/1001',
  });
  const indianaVersionIds = await replaceTestBillVersions(db, indianaHouseBill, [
    {
      sourceKey: 'HB1001.01.INTR',
      sequence: 1,
      name: 'Introduced House Bill (H)',
      links: recorded.indianaLinks,
    },
  ]);
  const indianaVersionId = indianaVersionIds.get('HB1001.01.INTR');
  if (indianaVersionId === undefined) {
    throw new Error('scenario Indiana version was not inserted');
  }
  await insertTestSummary(db, {
    billVersionId: indianaVersionId,
    generator: 'lsa',
    headline: 'Test digest.',
    bodyMarkdown: 'The digest of the introduced bill.',
    structured: recorded.lsaStructured,
  });
  await replaceTestBillActions(db, indianaHouseBill, [
    {
      sourceKey: '1',
      sequence: 1,
      actedOn: '2026-01-06',
      description: 'First reading: referred to Committee',
      chamber: 'house',
      classification: ['introduction', 'referral-committee'],
    },
    {
      sourceKey: '2',
      sequence: 2,
      actedOn: '2026-02-10',
      description: 'Third reading: passed',
      chamber: 'senate',
      classification: ['passage'],
    },
  ]);
  await replaceTestSponsorships(db, indianaHouseBill, [
    {
      sourceKey: 'author',
      legislatorId: stateRepresentative,
      sponsorName: 'Representative',
      role: 'author',
      isPrimary: true,
      chamber: 'house',
    },
    {
      sourceKey: 'coauthor',
      legislatorId: null,
      sponsorName: 'Unresolved Coauthor',
      role: 'coauthor',
      isPrimary: false,
      chamber: 'house',
    },
    {
      sourceKey: 'sponsor',
      legislatorId: stateSenator,
      sponsorName: 'Senator',
      role: 'sponsor',
      isPrimary: true,
      chamber: 'senate',
    },
    {
      sourceKey: 'cosponsor',
      legislatorId: closedThenOpenLegislator,
      sponsorName: 'Open',
      role: 'cosponsor',
      isPrimary: false,
      chamber: 'senate',
    },
  ]);
  const indianaSecondBill = await insertTestBill(db, {
    sessionId: indianaSession,
    level: 'state',
    chamber: 'house',
    billType: 'hb',
    number: 1002,
    identifier: 'HB 1002',
    slug: SCENARIO_BILL_SLUGS.indianaSecondBill,
    detailFetchedAt: SCENARIO_DETAIL_FETCHED_AT,
    title: 'Test Second Indiana House Bill',
    introducedOn: '2026-01-07',
    latestActionOn: '2026-01-07',
    latestActionText: 'First reading.',
  });
  await replaceTestSponsorships(db, indianaSecondBill, [
    {
      sourceKey: 'author',
      legislatorId: stateRepresentative,
      sponsorName: 'Representative',
      role: 'author',
      isPrimary: true,
      chamber: 'house',
    },
  ]);
  const indianaEmptyBill = await insertTestBill(db, {
    sessionId: indianaSession,
    level: 'state',
    chamber: 'senate',
    billType: 'sjr',
    number: 1,
    identifier: 'SJR 1',
    slug: SCENARIO_BILL_SLUGS.indianaEmptyBill,
    detailFetchedAt: SCENARIO_DETAIL_FETCHED_AT,
    title: 'Test Empty Joint Resolution',
    introducedOn: '2026-01-08',
  });

  // A federal bill known only from the listing (detail_fetched_at null), as between budgeted runs.
  const federalPendingBill = await insertTestBill(db, {
    sessionId: federalSession,
    level: 'federal',
    chamber: 'senate',
    billType: 's',
    number: 3257,
    identifier: 'S. 3257',
    slug: SCENARIO_BILL_SLUGS.federalPendingBill,
    title: recorded.listingRaw.title,
    introducedOn: '2025-11-20',
    latestActionOn: '2026-09-24',
    latestActionText: 'Passed Senate with an amendment by Unanimous Consent.',
    raw: recorded.listingRaw,
    detailFetchedAt: null,
  });

  // Votes.
  const houseVote = await insertTestVote(db, {
    sessionId: federalSession,
    level: 'federal',
    chamber: 'house',
    source: 'congress_gov',
    sourceId: SCENARIO_VOTE_KEYS.houseVote.sourceId,
    congressSession: 1,
    rollCallNumber: 17,
    billId: federalHouseBill,
    votedOn: '2025-03-01',
    votedAt: new Date('2025-03-01T20:15:00.000Z'),
    question: 'On Passage',
    result: 'Passed',
    passed: true,
    majorityRequirement: '1/2',
    yesCount: 430,
    noCount: 0,
    notVotingCount: 2,
    sourceUrl: 'https://clerk.house.gov/evs/2025/roll017.xml',
  });
  await replaceTestVotePositions(db, houseVote, [
    {
      voterKey: recorded.indianaMemberSponsor.bioguideId,
      voterName: 'Representative',
      legislatorId: federalRepresentative,
      option: 'yes',
      rawOption: 'Yea',
      party: 'Democratic',
    },
    {
      voterKey: 'X000001',
      voterName: 'Unresolved',
      legislatorId: null,
      option: 'yes',
      rawOption: 'Yea',
      party: 'Republican',
    },
  ]);
  const senateVote = await insertTestVote(db, {
    sessionId: federalSession,
    level: 'federal',
    chamber: 'senate',
    source: 'senate_gov',
    sourceId: SCENARIO_VOTE_KEYS.senateVote.sourceId,
    congressSession: 2,
    rollCallNumber: 31,
    votedOn: '2026-02-12',
    question: 'On the Nomination',
    motionKind: 'nomination',
    description: 'A nomination, en bloc.',
    result: 'Nomination Confirmed',
    passed: true,
    yesCount: 50,
    noCount: 50,
    documents: recorded.enBlocDocuments,
    raw: { roll_call_vote: { tie_breaker: recorded.yeaTieBreaker } },
  });
  await replaceTestVotePositions(db, senateVote, [
    {
      voterKey: 'S999',
      voterName: 'Senator',
      legislatorId: federalSenator,
      option: 'yes',
      rawOption: 'Yea',
      party: 'Republican',
    },
  ]);
  const indianaSenateVote = await insertTestVote(db, {
    sessionId: indianaSession,
    level: 'state',
    chamber: 'senate',
    source: 'openstates',
    sourceId: SCENARIO_VOTE_KEYS.indianaSenateVote.sourceId,
    rollCallNumber: 40,
    billId: indianaHouseBill,
    votedOn: '2026-02-10',
    question: 'HB 1001 - Third Reading',
    motionKind: 'passage',
    result: 'pass',
    passed: true,
    yesCount: 3,
    noCount: 1,
    notVotingCount: 1,
  });
  const indianaPositions = [
    {
      voterKey: 'p:senator',
      voterName: 'Senator',
      legislatorId: stateSenator,
      option: 'yes' as const,
      rawOption: 'yea',
    },
    {
      voterKey: 'p:open',
      voterName: 'Open',
      legislatorId: closedThenOpenLegislator,
      option: 'no' as const,
      rawOption: 'nay',
    },
    {
      voterKey: 'p:representative',
      voterName: 'Representative',
      legislatorId: stateRepresentative,
      option: 'yes' as const,
      rawOption: 'yea',
    },
    {
      voterKey: 'p:former',
      voterName: 'Former',
      legislatorId: inactiveLegislator,
      option: 'excused' as const,
      rawOption: 'excused',
    },
    {
      voterKey: 'p:removed',
      voterName: 'Removed',
      legislatorId: removedTermLegislator,
      option: 'yes' as const,
      rawOption: 'yea',
    },
  ];
  await replaceTestVotePositions(db, indianaSenateVote, indianaPositions);
  await replaceTestVotePositions(db, indianaSenateVote, indianaPositions.slice(0, 4));
  const removedVote = await insertTestVote(db, {
    sessionId: indianaSession,
    level: 'state',
    chamber: 'house',
    source: 'openstates',
    sourceId: SCENARIO_VOTE_KEYS.removedVote.sourceId,
    rollCallNumber: 5,
    billId: indianaHouseBill,
    votedOn: '2026-02-20',
    question: 'HB 1001 - Concurrence',
    result: 'pass',
    passed: true,
    yesCount: 1,
  });
  await replaceTestVotePositions(db, removedVote, [
    {
      voterKey: 'p:representative',
      voterName: 'Representative',
      legislatorId: stateRepresentative,
      option: 'yes',
      rawOption: 'yea',
    },
  ]);
  await removeTestVote(db, removedVote);

  return {
    legislatorIds: {
      federalRepresentative,
      federalSenator,
      stateSenator,
      stateRepresentative,
      inactiveLegislator,
      removedTermLegislator,
      closedThenOpenLegislator,
      reelectedFederalRepresentative,
    },
    billIds: {
      federalHouseBill,
      federalSenateBill,
      indianaHouseBill,
      indianaSecondBill,
      indianaEmptyBill,
      federalPendingBill,
    },
    voteIds: { houseVote, senateVote, indianaSenateVote, removedVote },
    federalRepresentativeBioguideId: recorded.indianaMemberSponsor.bioguideId,
  };
}
