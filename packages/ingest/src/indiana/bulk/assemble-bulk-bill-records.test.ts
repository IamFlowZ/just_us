import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Result } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mapBillRecord } from '../map/map-bill.js';
import type { OpenStatesBillRecord, OpenStatesVoteRecord } from '../records/bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import {
  RECORDED_BLAKE_JOHNSON_ID,
  RECORDED_TYLER_JOHNSON_ID,
  recordedDirectory,
  recordedLegislatorId,
} from '../test-support/recorded-fixtures.js';
import { assembleBulkBillRecords, BULK_RAW_ADAPTER } from './assemble-bulk-bill-records.js';
import type { CsvTable } from './csv.js';
import { type BulkCsvTables, readBulkCsvArchive } from './read-bulk-csv-archive.js';
import { readZipArchive } from './zip-archive.js';

function expectOk<Value, Problem>(result: Result<Value, Problem>): Value {
  if (!result.ok) {
    throw new Error(`expected Ok, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

/** The real, trimmed Indiana 2026 export: HB 1032, HB 1065 and SB 164. */
const bulk = expectOk(
  readBulkCsvArchive(
    expectOk(
      readZipArchive(
        new Uint8Array(
          readFileSync(join(import.meta.dirname, 'fixtures', 'in-2026-csv-trimmed.zip')),
        ),
      ),
    ),
  ),
);
const HB_1065_ID = 'ocd-bill/ea6b8c9c-fd0b-4f51-87db-c6a8d56eed75';
const GENERATED_AT = '2026-09-27T23:05:57.623Z';

type CsvRow = Readonly<Record<string, string>>;

/** A cell by column name. */
function cellOf(row: CsvRow, column: string): string | undefined {
  return row[column];
}

function editTable(
  table: CsvTable | null,
  edit: (records: readonly CsvRow[]) => readonly CsvRow[],
): CsvTable {
  if (table === null) {
    throw new Error('the fixture has this table');
  }
  return { header: table.header, records: edit(table.records) };
}

function withTables(changes: Partial<BulkCsvTables['tables']>): BulkCsvTables {
  return { readme: bulk.readme, tables: { ...bulk.tables, ...changes } };
}

function recordOf(
  records: readonly OpenStatesBillRecord[],
  identifier: string,
): OpenStatesBillRecord {
  const record = records.find((candidate) => candidate.identifier === identifier);
  if (record === undefined) {
    throw new Error(`no ${identifier}`);
  }
  return record;
}

function voteBySource(record: OpenStatesBillRecord, pdfName: string): OpenStatesVoteRecord {
  const vote = record.votes?.find((candidate) => candidate.sources[0]?.url.endsWith(pdfName));
  if (vote === undefined) {
    throw new Error(`no vote ${pdfName}`);
  }
  return vote;
}

describe('assembleBulkBillRecords on the real 2026 export', () => {
  const assembly = assembleBulkBillRecords(bulk);

  it('assembles every bill, sorted by identifier', () => {
    expect(assembly.records.map((record) => record.identifier)).toEqual([
      'HB 1032',
      'HB 1065',
      'SB 164',
    ]);
    expect(assembly.failures).toEqual([]);
    expect(assembly.votesWithoutBill).toBe(0);
  });

  it('carries the bill fields, with the README time as updatedAt and fetchedAt', () => {
    const hb1065 = recordOf(assembly.records, 'HB 1065');
    expect(hb1065).toMatchObject({
      openstatesBillId: HB_1065_ID,
      sessionIdentifier: '2026',
      title: 'Ban on gratuities for public officials.',
      classification: ['bill'],
      subjects: [
        'CIVIL LAW AND PROCEDURE; Liabilities, Damages, and Penalties',
        'CRIMINAL LAW AND PROCEDURE; Creation of New Offenses',
        'LOCAL ELECTED OFFICIALS; Generally',
      ],
      originOrganizationClassification: 'lower',
      updatedAt: GENERATED_AT,
      fetchedAt: GENERATED_AT,
      openstatesUrl: null,
      sources: [
        { url: 'https://api.iga.in.gov/2026/bills/hb1065', note: 'API details' },
        { url: 'https://iga.in.gov/legislative/2026/bills/house/1065', note: '' },
      ],
    });
  });

  it('parses sponsorship roles and primary flags', () => {
    const hb1065 = recordOf(assembly.records, 'HB 1065');
    expect(
      hb1065.sponsorships.map((sponsor) => [sponsor.name, sponsor.classification, sponsor.primary]),
    ).toEqual([
      ['Harold Slager', 'author', true],
      ['Julie Olthoff', 'coauthor', false],
      ['Rick Niemeyer', 'sponsor', true],
      ['Aaron Freeman', 'sponsor', true],
      ['Fady Qaddoura', 'cosponsor', false],
    ]);
    expect(hb1065.sponsorships[0]).toEqual({
      name: 'Harold Slager',
      classification: 'author',
      primary: true,
      entityType: 'person',
      personId: 'ocd-person/b71e9f3a-2c59-4e18-80e6-da0a7cc51648',
    });
  });

  it('sorts actions by order and resolves their chambers', () => {
    const hb1065 = recordOf(assembly.records, 'HB 1065');
    expect(hb1065.actions.map((action) => action.order)).toEqual(
      Array.from({ length: hb1065.actions.length }, (_, index) => index),
    );
    expect(hb1065.actions[1]).toMatchObject({
      order: 1,
      date: '2025-12-05',
      description: 'First reading: referred to Committee on Courts and Criminal Code',
      classification: ['reading-1', 'referral-committee'],
      organizationClassification: 'lower',
    });
    expect(new Set(hb1065.actions.map((action) => action.organizationClassification))).toEqual(
      new Set(['lower', 'upper']),
    );
  });

  it('attaches version PDF links', () => {
    const hb1065 = recordOf(assembly.records, 'HB 1065');
    expect(hb1065.versions).toContainEqual({
      note: 'Engrossed House Bill (H)',
      date: '',
      links: [
        {
          url: 'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/HB1065.05.ENGS.pdf',
          mediaType: 'application/pdf',
        },
      ],
    });
  });

  it('assembles Senate roll call 231 on HB 1065 with its counts and voters', () => {
    const vote = voteBySource(recordOf(assembly.records, 'HB 1065'), 'HB1065.231_S.pdf');
    expect(vote).toMatchObject({
      openstatesVoteId: 'ocd-vote/6954e9c3-2d28-4846-8ec2-4f337a50f997',
      motionText: 'HB 1065 - Niemeyer - 3rd Reading',
      motionClassification: ['passage'],
      startDate: '2026-02-24T11:35:46-05:00',
      result: 'pass',
      organizationClassification: 'upper',
    });
    expect(vote.positions).toHaveLength(50);
    expect(Object.fromEntries(vote.counts.map((count) => [count.option, count.value]))).toEqual({
      yes: 47,
      no: 1,
      excused: 2,
      'not voting': 0,
    });
    expect(vote.positions).toContainEqual({
      option: 'yes',
      voterName: 'Jackson, L',
      voterPersonId: null,
    });
    expect(vote.positions).toContainEqual({
      option: 'yes',
      voterName: 'Walker G',
      voterPersonId: 'ocd-person/0bee6f8c-db8b-4e92-8bd4-799c71c55c2c',
    });
  });

  it('keeps the House roll call 344 on SB 164 with Mr. Speaker', () => {
    const vote = voteBySource(recordOf(assembly.records, 'SB 164'), 'SB0164.344_H.pdf');
    expect(vote.organizationClassification).toBe('lower');
    expect(vote.positions).toHaveLength(100);
    expect(vote.positions.filter((position) => position.voterName === 'Mr. Speaker')).toEqual([
      {
        option: 'not voting',
        voterName: 'Mr. Speaker',
        voterPersonId: 'ocd-person/d2667b82-c381-495d-b533-c70a9ae92ec0',
      },
    ]);
  });

  it('carries one Digest abstract per bill, found under the upper-case IN/2026/ entry (M2-11)', () => {
    expect(bulk.tables.billAbstracts).not.toBeNull();
    expect(
      assembly.records.map((record) => [
        record.identifier,
        record.abstracts?.map((abstract) => abstract.note),
      ]),
    ).toEqual([
      ['HB 1032', ['Digest']],
      ['HB 1065', ['Digest']],
      ['SB 164', ['Digest']],
    ]);
    expect(recordOf(assembly.records, 'HB 1065').abstracts?.[0]?.abstract).toMatch(
      /^Provides that a person who knowingly or intentionally violates/,
    );
  });

  it('keeps the joined CSV rows in raw', () => {
    const hb1065 = recordOf(assembly.records, 'HB 1065');
    expect(hb1065.raw.adapter).toBe(BULK_RAW_ADAPTER);
    expect(Object.keys(hb1065.raw.payload as object)).toEqual([
      'bill',
      'abstracts',
      'sources',
      'sponsorships',
      'actions',
      'versions',
    ]);
    expect(hb1065.actions[0]?.raw).toMatchObject({ order: '0', classification: '[]' });
    const vote = voteBySource(hb1065, 'HB1065.231_S.pdf');
    expect(vote.raw.adapter).toBe(BULK_RAW_ADAPTER);
    expect(Object.keys(vote.raw.payload as object)).toEqual([
      'vote',
      'people',
      'counts',
      'sources',
    ]);
  });
});

/** The subset of the recorded API bill the comparison reads. */
const apiLinkSchema = z.object({ url: z.string(), note: z.string() });
const apiBillsPageSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      classification: z.array(z.string()),
      subject: z.array(z.string()),
      sources: z.array(apiLinkSchema),
      sponsorships: z.array(
        z.object({
          name: z.string(),
          classification: z.string(),
          primary: z.boolean(),
          entity_type: z.string(),
          person: z.object({ id: z.string() }).nullish(),
        }),
      ),
      actions: z.array(
        z.object({
          order: z.number(),
          date: z.string(),
          description: z.string(),
          classification: z.array(z.string()),
          organization: z.object({ classification: z.string() }),
        }),
      ),
      versions: z.array(
        z.object({
          note: z.string(),
          date: z.string(),
          links: z.array(z.object({ url: z.string(), media_type: z.string() })),
        }),
      ),
      abstracts: z.array(z.object({ abstract: z.string(), note: z.string().nullish() })),
      votes: z.array(
        z.object({
          id: z.string(),
          motion_text: z.string(),
          start_date: z.string(),
          result: z.string(),
          motion_classification: z.array(z.string()),
          organization: z.object({ classification: z.string() }),
          counts: z.array(z.object({ option: z.string(), value: z.number() })),
          votes: z.array(
            z.object({
              option: z.string(),
              voter_name: z.string(),
              voter: z.object({ id: z.string() }).nullish(),
            }),
          ),
          sources: z.array(apiLinkSchema),
        }),
      ),
    }),
  ),
});
const recordedExchangeSchema = z.object({
  request: z.object({ url: z.string() }),
  response: z.object({ body: z.string() }),
});

/** The API fixture recorded for the same three bills (`identifier=` request). */
function readApiBills(): z.output<typeof apiBillsPageSchema>['results'] {
  const directory = join(import.meta.dirname, '..', 'client', 'fixtures');
  // `.json` only: the openstates/people exchanges live in a subdirectory (M2-17).
  for (const name of readdirSync(directory).filter((entry) => entry.endsWith('.json'))) {
    const exchange = recordedExchangeSchema.parse(
      JSON.parse(readFileSync(join(directory, name), 'utf8')),
    );
    // The 2026-09-27 identifier= page (HB 1065, HB 1032, SB 164), not the M2-11 digest edge page.
    if (exchange.request.url.includes('identifier=HB+1065')) {
      return apiBillsPageSchema.parse(JSON.parse(exchange.response.body)).results;
    }
  }
  throw new Error('no identifier= fixture');
}

const sorted = <Item>(items: readonly Item[]): readonly string[] =>
  items.map((item) => JSON.stringify(item)).sort();

describe('the bulk adapter agrees with the API on the same bills', () => {
  const apiBills = readApiBills();

  it.each(['HB 1032', 'HB 1065', 'SB 164'])('%s', (identifier) => {
    const record = recordOf(assembleBulkBillRecords(bulk).records, identifier);
    const api = apiBills.find((bill) => bill.id === record.openstatesBillId);
    if (api === undefined) {
      throw new Error(`the API fixture lacks ${identifier}`);
    }
    expect([record.title, record.classification, record.subjects]).toEqual([
      api.title,
      api.classification,
      api.subject,
    ]);
    expect(sorted(record.sources)).toEqual(sorted(api.sources));
    expect(
      sorted(
        record.sponsorships.map((s) => [
          s.name,
          s.classification,
          s.primary,
          s.entityType,
          s.personId,
        ]),
      ),
    ).toEqual(
      sorted(
        api.sponsorships.map((s) => [
          s.name,
          s.classification,
          s.primary,
          s.entity_type,
          s.person?.id ?? null,
        ]),
      ),
    );
    expect(
      record.actions.map((a) => [
        a.order,
        a.date,
        a.description,
        a.classification,
        a.organizationClassification,
      ]),
    ).toEqual(
      api.actions
        .toSorted((left, right) => left.order - right.order)
        .map((a) => [
          a.order,
          a.date,
          a.description,
          a.classification,
          a.organization.classification,
        ]),
    );
    expect(
      sorted(
        record.versions.map((v) => [v.note, v.date, v.links.map((l) => [l.url, l.mediaType])]),
      ),
    ).toEqual(
      sorted(api.versions.map((v) => [v.note, v.date, v.links.map((l) => [l.url, l.media_type])])),
    );
    expect(record.abstracts).toEqual(
      api.abstracts.map((abstract) => ({ abstract: abstract.abstract, note: abstract.note ?? '' })),
    );
    expect(sorted((record.votes ?? []).map((vote) => vote.openstatesVoteId))).toEqual(
      sorted(api.votes.map((vote) => vote.id)),
    );
    for (const vote of record.votes ?? []) {
      const apiVote = api.votes.find((candidate) => candidate.id === vote.openstatesVoteId);
      expect(apiVote).toBeDefined();
      expect([
        vote.motionText,
        vote.startDate,
        vote.result,
        vote.organizationClassification,
        vote.motionClassification,
      ]).toEqual([
        apiVote?.motion_text,
        apiVote?.start_date,
        apiVote?.result,
        apiVote?.organization.classification,
        apiVote?.motion_classification,
      ]);
      expect(sorted(vote.counts)).toEqual(sorted(apiVote?.counts ?? []));
      expect(sorted(vote.positions.map((p) => [p.voterName, p.voterPersonId, p.option]))).toEqual(
        sorted((apiVote?.votes ?? []).map((p) => [p.voter_name, p.voter?.id ?? null, p.option])),
      );
      expect(vote.sources).toEqual(apiVote?.sources);
    }
  });
});

describe('assembleBulkBillRecords failures', () => {
  it('fails only the bill whose list cell is unparseable', () => {
    const assembly = assembleBulkBillRecords(
      withTables({
        bills: editTable(bulk.tables.bills, (rows) =>
          rows.map((row) =>
            cellOf(row, 'id') === HB_1065_ID ? { ...row, classification: "['bill'" } : row,
          ),
        ),
      }),
    );
    expect(assembly.records.map((record) => record.identifier)).toEqual(['HB 1032', 'SB 164']);
    expect(assembly.failures).toEqual([
      {
        kind: 'record-schema',
        openstatesBillId: HB_1065_ID,
        identifier: 'HB 1065',
        message: `bills.csv classification of ${HB_1065_ID}: not a list literal`,
      },
    ]);
  });

  it.each([
    [
      'billActions',
      'order',
      'x',
      `bill_actions.csv order of ${HB_1065_ID}: expected a non-negative integer`,
    ],
    [
      'billSponsorships',
      'primary',
      'yes',
      `bill_sponsorships.csv primary of ${HB_1065_ID}: expected True or False`,
    ],
  ] as const)('fails the bill on a bad %s %s cell', (file, column, value, message) => {
    const assembly = assembleBulkBillRecords(
      withTables({
        [file]: editTable(bulk.tables[file], (rows) =>
          rows.map((row) =>
            cellOf(row, 'bill_id') === HB_1065_ID ? { ...row, [column]: value } : row,
          ),
        ),
      }),
    );
    expect(assembly.failures).toEqual([
      { kind: 'record-schema', openstatesBillId: HB_1065_ID, identifier: 'HB 1065', message },
    ]);
  });

  it('fails the bill on a negative vote count', () => {
    const vote231 = 'ocd-vote/6954e9c3-2d28-4846-8ec2-4f337a50f997';
    const assembly = assembleBulkBillRecords(
      withTables({
        voteCounts: editTable(bulk.tables.voteCounts, (rows) =>
          rows.map((row) =>
            cellOf(row, 'vote_event_id') === vote231 ? { ...row, value: '-1' } : row,
          ),
        ),
      }),
    );
    expect(assembly.failures).toEqual([
      {
        kind: 'record-schema',
        openstatesBillId: HB_1065_ID,
        identifier: 'HB 1065',
        message: `vote_counts.csv value of ${vote231}: expected a non-negative integer`,
      },
    ]);
  });

  it('fails the bill whose vote names an unknown organization', () => {
    const assembly = assembleBulkBillRecords(
      withTables({
        votes: editTable(bulk.tables.votes, (rows) =>
          rows.map((row) =>
            cellOf(row, 'bill_id') === HB_1065_ID
              ? { ...row, organization_id: 'ocd-organization/unknown' }
              : row,
          ),
        ),
      }),
    );
    expect(assembly.failures).toHaveLength(1);
    expect(assembly.failures[0]).toMatchObject({ kind: 'bulk-reference', identifier: 'HB 1065' });
    expect(assembly.records).toHaveLength(2);
  });

  it('turns an unknown action organization into a null chamber', () => {
    const assembly = assembleBulkBillRecords(
      withTables({
        billActions: editTable(bulk.tables.billActions, (rows) =>
          rows.map((row) =>
            cellOf(row, 'bill_id') === HB_1065_ID && cellOf(row, 'order') === '0'
              ? { ...row, organization_id: 'ocd-organization/unknown' }
              : row,
          ),
        ),
      }),
    );
    expect(recordOf(assembly.records, 'HB 1065').actions[0]?.organizationClassification).toBeNull();
  });

  it('counts votes whose bill is unknown or missing and skips them', () => {
    const assembly = assembleBulkBillRecords(
      withTables({
        votes: editTable(bulk.tables.votes, (rows) => {
          const [first, second] = rows;
          if (first === undefined || second === undefined) {
            throw new Error('the fixture has votes');
          }
          return [
            ...rows,
            { ...first, id: 'ocd-vote/orphan-1', bill_id: 'ocd-bill/unknown' },
            { ...second, id: 'ocd-vote/orphan-2', bill_id: '' },
          ];
        }),
      }),
    );
    expect(assembly.votesWithoutBill).toBe(2);
    expect(assembly.failures).toEqual([]);
    expect(assembly.records.flatMap((record) => record.votes ?? [])).toHaveLength(7);
  });

  it('marks every bill "votes not provided" when votes.csv is absent', () => {
    const assembly = assembleBulkBillRecords(
      withTables({ votes: null, votePeople: null, voteCounts: null, voteSources: null }),
    );
    expect(assembly.records.map((record) => record.votes)).toEqual([null, null, null]);
  });

  it('gives a bill without vote rows an empty vote set when votes.csv is present', () => {
    const assembly = assembleBulkBillRecords(
      withTables({
        votes: editTable(bulk.tables.votes, (rows) =>
          rows.filter((row) => cellOf(row, 'bill_id') !== HB_1065_ID),
        ),
      }),
    );
    expect(recordOf(assembly.records, 'HB 1065').votes).toEqual([]);
  });

  it('marks every bill "abstracts not provided" when bill_abstracts.csv is absent (M2-11)', () => {
    const assembly = assembleBulkBillRecords(withTables({ billAbstracts: null }));
    expect(assembly.records.map((record) => record.abstracts)).toEqual([null, null, null]);
  });

  it('gives a bill without abstract rows an empty abstract set when the file is present', () => {
    const assembly = assembleBulkBillRecords(
      withTables({
        billAbstracts: editTable(bulk.tables.billAbstracts, (rows) =>
          rows.filter((row) => cellOf(row, 'bill_id') !== HB_1065_ID),
        ),
      }),
    );
    expect(recordOf(assembly.records, 'HB 1065').abstracts).toEqual([]);
    expect(recordOf(assembly.records, 'SB 164').abstracts).toHaveLength(1);
  });

  it('fails a repeated bill id and keeps the first', () => {
    const assembly = assembleBulkBillRecords(
      withTables({
        bills: editTable(bulk.tables.bills, (rows) => [
          ...rows,
          ...rows.filter((row) => cellOf(row, 'id') === HB_1065_ID),
        ]),
      }),
    );
    expect(assembly.records.map((record) => record.identifier)).toEqual([
      'HB 1032',
      'HB 1065',
      'SB 164',
    ]);
    expect(assembly.failures).toEqual([
      {
        kind: 'record-schema',
        openstatesBillId: HB_1065_ID,
        identifier: 'HB 1065',
        message: `bills.csv repeats bill id ${HB_1065_ID}`,
      },
    ]);
  });

  it('sorts identifiers naturally', () => {
    const assembly = assembleBulkBillRecords(
      withTables({
        bills: editTable(bulk.tables.bills, (rows) => {
          const [template] = rows;
          if (template === undefined) {
            throw new Error('the fixture has bills');
          }
          return ['HB 10', 'SB 1', 'HB 2', 'HJR 3'].map((identifier, index) => ({
            ...template,
            id: `ocd-bill/test-${index}`,
            identifier,
          }));
        }),
      }),
    );
    expect(assembly.records.map((record) => record.identifier)).toEqual([
      'HB 2',
      'HB 10',
      'HJR 3',
      'SB 1',
    ]);
  });
});

describe('the chamber rule through a bulk record (M2-14)', () => {
  const ROLL_CALL_231_VOTE_ID = 'ocd-vote/6954e9c3-2d28-4846-8ec2-4f337a50f997';

  it('re-attributes a House member\'s voter_id on Senate "Johnson" to the senator, as for the API', () => {
    // The trimmed export's "Johnson" on roll call 231 carries Tyler Johnson's id; the test swaps in
    // Blake Johnson's id through the CSV row (not the fixture file), as upstream now sends it.
    const original = bulk.tables.votePeople?.records.find(
      (row) =>
        cellOf(row, 'vote_event_id') === ROLL_CALL_231_VOTE_ID &&
        cellOf(row, 'voter_name') === 'Johnson',
    );
    expect(original === undefined ? undefined : cellOf(original, 'voter_id')).toBe(
      RECORDED_TYLER_JOHNSON_ID,
    );
    const assembly = assembleBulkBillRecords(
      withTables({
        votePeople: editTable(bulk.tables.votePeople, (rows) =>
          rows.map((row) =>
            cellOf(row, 'vote_event_id') === ROLL_CALL_231_VOTE_ID &&
            cellOf(row, 'voter_name') === 'Johnson'
              ? { ...row, voter_id: RECORDED_BLAKE_JOHNSON_ID }
              : row,
          ),
        ),
      }),
    );
    const mapped = expectOk(
      mapBillRecord(recordOf(assembly.records, 'HB 1065'), {
        sessionId: '11111111-1111-4111-8111-111111111111',
        sessionIdentifier: '2026',
        directory: recordedDirectory(),
        previous: NO_PREVIOUS_RESOLUTIONS,
      }),
    );
    const rollCall231 = mapped.votes?.find(
      (vote) => vote.vote.sourceId === 'in:2026:senate:rc:231',
    );
    expect(
      rollCall231?.positions.find((position) => position.voterName === 'Johnson'),
    ).toMatchObject({
      legislatorId: recordedLegislatorId(RECORDED_TYLER_JOHNSON_ID),
      voterKey: RECORDED_TYLER_JOHNSON_ID,
    });
    expect(mapped.chamberCorrections).toMatchObject([
      {
        voteSourceId: 'in:2026:senate:rc:231',
        voterName: 'Johnson',
        toLegislator: 'Tyler Johnson',
      },
    ]);
  });
});
