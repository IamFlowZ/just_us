/**
 * The bulk adapter's assembly step (design §3.5, §4.5): joins the export's tables into one
 * `OpenStatesBillRecord` per bill, the same shape the API adapter produces, so one mapper serves
 * both. Pure. A problem in one bill's rows (an unparseable Python literal, a bad integer, a vote
 * whose chamber organization is unknown) fails only that bill.
 */
import { err, ok, type Result } from '@just-us/shared';
import type { BillFailureKind, BillMappingFailure } from '../map/mapping-issues.js';
import type {
  OpenStatesActionRecord,
  OpenStatesBillRecord,
  OpenStatesLinkRecord,
  OpenStatesSponsorshipRecord,
  OpenStatesVersionRecord,
  OpenStatesVoteCountRecord,
  OpenStatesVotePositionRecord,
  OpenStatesVoteRecord,
  RawAdapter,
} from '../records/bill-record.js';
import { BULK_CSV_FILES, type BulkCsvFileKey } from './bulk-csv-files.js';
import type { CsvTable } from './csv.js';
import { parsePythonBoolean, parsePythonStringList } from './python-literals.js';
import type { BulkCsvTables } from './read-bulk-csv-archive.js';

/** The `raw` envelope tag of every bulk record. */
export const BULK_RAW_ADAPTER = 'openstates-bulk-csv-2' as const satisfies RawAdapter;

/** Every bill of an archive, as records or as per-bill failures. */
export interface BulkAssembly {
  /** Sorted by identifier (HB 2 before HB 10); `votes` null on every record when votes.csv is absent. */
  readonly records: readonly OpenStatesBillRecord[];
  /** One per bill that could not be assembled; the other bills are unaffected. */
  readonly failures: readonly BillMappingFailure[];
  /** Vote events whose `bill_id` is empty or names no bill in bills.csv; counted and skipped. */
  readonly votesWithoutBill: number;
}

/** One CSV row, keyed by column. */
type CsvRow = Readonly<Record<string, string>>;

/** Why one bill could not be assembled. */
interface AssemblyProblem {
  readonly kind: Extract<BillFailureKind, 'record-schema' | 'bulk-reference'>;
  readonly message: string;
}

const NON_NEGATIVE_INTEGER_PATTERN = /^\d+$/;
const DIGIT_RUN_PATTERN = /(\d+)/;

/** A required column's value; readBulkCsvArchive has verified that every required column exists. */
function cell(row: CsvRow, column: string): string {
  const value = row[column];
  if (value === undefined) {
    throw new Error(
      `Bulk CSV row has no "${column}" column; readBulkCsvArchive should have caught it`,
    );
  }
  return value;
}

function rowsOf(table: CsvTable | null): readonly CsvRow[] {
  return table?.records ?? [];
}

function groupRows(
  rows: readonly CsvRow[],
  column: string,
): ReadonlyMap<string, readonly CsvRow[]> {
  const groups = new Map<string, CsvRow[]>();
  for (const row of rows) {
    const key = cell(row, column);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [row]);
    } else {
      group.push(row);
    }
  }
  return groups;
}

function mapAll<Item, Mapped>(
  items: readonly Item[],
  map: (item: Item) => Result<Mapped, AssemblyProblem>,
): Result<readonly Mapped[], AssemblyProblem> {
  const mapped: Mapped[] = [];
  for (const item of items) {
    const result = map(item);
    if (!result.ok) {
      return result;
    }
    mapped.push(result.value);
  }
  return ok(mapped);
}

/** `<file> <column> of <row id>`, the location prefix of a problem message. */
function describeCell(file: BulkCsvFileKey, column: string, rowId: string): string {
  return `${BULK_CSV_FILES[file].suffix}.csv ${column} of ${rowId}`;
}

function readStringList(
  row: CsvRow,
  file: BulkCsvFileKey,
  column: string,
  rowId: string,
): Result<readonly string[], AssemblyProblem> {
  const parsed = parsePythonStringList(cell(row, column));
  return parsed.ok
    ? parsed
    : err({
        kind: 'record-schema',
        message: `${describeCell(file, column, rowId)}: ${parsed.error.message}`,
      });
}

function readNonNegativeInteger(
  row: CsvRow,
  file: BulkCsvFileKey,
  column: string,
  rowId: string,
): Result<number, AssemblyProblem> {
  const text = cell(row, column);
  const value = Number(text);
  return NON_NEGATIVE_INTEGER_PATTERN.test(text) && Number.isSafeInteger(value)
    ? ok(value)
    : err({
        kind: 'record-schema',
        message: `${describeCell(file, column, rowId)}: expected a non-negative integer`,
      });
}

function toLink(row: CsvRow): OpenStatesLinkRecord {
  return { url: cell(row, 'url'), note: cell(row, 'note') };
}

/** Natural order: 'HB 2' < 'HB 10' < 'SB 1'; ties by bill id, so the order is total. */
function compareBillRows(left: CsvRow, right: CsvRow): number {
  const leftParts = cell(left, 'identifier').split(DIGIT_RUN_PATTERN);
  const rightParts = cell(right, 'identifier').split(DIGIT_RUN_PATTERN);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index] ?? '';
    const rightPart = rightParts[index] ?? '';
    if (leftPart === rightPart) {
      continue;
    }
    // split() with a capturing group puts the digit runs at odd indexes.
    if (index % 2 === 1 && leftPart !== '' && rightPart !== '') {
      return Number(leftPart) - Number(rightPart) || (leftPart < rightPart ? -1 : 1);
    }
    return leftPart < rightPart ? -1 : 1;
  }
  const leftId = cell(left, 'id');
  const rightId = cell(right, 'id');
  if (leftId === rightId) {
    return 0;
  }
  return leftId < rightId ? -1 : 1;
}

/** The joined tables every bill draws from. */
interface BulkIndexes {
  readonly generatedAt: string;
  readonly votesProvided: boolean;
  /** False when the archive has no bill_abstracts.csv: every record's `abstracts` is then null. */
  readonly abstractsProvided: boolean;
  readonly organizationClassifications: ReadonlyMap<string, string>;
  readonly abstractsByBill: ReadonlyMap<string, readonly CsvRow[]>;
  readonly actionsByBill: ReadonlyMap<string, readonly CsvRow[]>;
  readonly sourcesByBill: ReadonlyMap<string, readonly CsvRow[]>;
  readonly sponsorshipsByBill: ReadonlyMap<string, readonly CsvRow[]>;
  readonly versionsByBill: ReadonlyMap<string, readonly CsvRow[]>;
  readonly linksByVersion: ReadonlyMap<string, readonly CsvRow[]>;
  readonly votesByBill: ReadonlyMap<string, readonly CsvRow[]>;
  readonly peopleByVote: ReadonlyMap<string, readonly CsvRow[]>;
  readonly countsByVote: ReadonlyMap<string, readonly CsvRow[]>;
  readonly sourcesByVote: ReadonlyMap<string, readonly CsvRow[]>;
}

function buildIndexes(bulk: BulkCsvTables): BulkIndexes {
  const { tables } = bulk;
  return {
    generatedAt: bulk.readme.generatedAt,
    votesProvided: tables.votes !== null,
    abstractsProvided: tables.billAbstracts !== null,
    organizationClassifications: new Map(
      rowsOf(tables.organizations).map((row) => [cell(row, 'id'), cell(row, 'classification')]),
    ),
    abstractsByBill: groupRows(rowsOf(tables.billAbstracts), 'bill_id'),
    actionsByBill: groupRows(rowsOf(tables.billActions), 'bill_id'),
    sourcesByBill: groupRows(rowsOf(tables.billSources), 'bill_id'),
    sponsorshipsByBill: groupRows(rowsOf(tables.billSponsorships), 'bill_id'),
    versionsByBill: groupRows(rowsOf(tables.billVersions), 'bill_id'),
    linksByVersion: groupRows(rowsOf(tables.billVersionLinks), 'version_id'),
    votesByBill: groupRows(rowsOf(tables.votes), 'bill_id'),
    peopleByVote: groupRows(rowsOf(tables.votePeople), 'vote_event_id'),
    countsByVote: groupRows(rowsOf(tables.voteCounts), 'vote_event_id'),
    sourcesByVote: groupRows(rowsOf(tables.voteSources), 'vote_event_id'),
  };
}

function assembleSponsorship(
  row: CsvRow,
  billId: string,
): Result<OpenStatesSponsorshipRecord, AssemblyProblem> {
  const primary = parsePythonBoolean(cell(row, 'primary'));
  if (!primary.ok) {
    return err({
      kind: 'record-schema',
      message: `${describeCell('billSponsorships', 'primary', billId)}: ${primary.error.message}`,
    });
  }
  const personId = cell(row, 'person_id');
  return ok({
    name: cell(row, 'name'),
    classification: cell(row, 'classification'),
    primary: primary.value,
    entityType: cell(row, 'entity_type'),
    personId: personId === '' ? null : personId,
  });
}

function assembleAction(
  row: CsvRow,
  billId: string,
  indexes: BulkIndexes,
): Result<OpenStatesActionRecord, AssemblyProblem> {
  const order = readNonNegativeInteger(row, 'billActions', 'order', billId);
  if (!order.ok) {
    return order;
  }
  const classification = readStringList(row, 'billActions', 'classification', billId);
  if (!classification.ok) {
    return classification;
  }
  return ok({
    order: order.value,
    date: cell(row, 'date'),
    description: cell(row, 'description'),
    classification: classification.value,
    organizationClassification:
      indexes.organizationClassifications.get(cell(row, 'organization_id')) ?? null,
    raw: row,
  });
}

function assembleVersion(row: CsvRow, indexes: BulkIndexes): OpenStatesVersionRecord {
  return {
    note: cell(row, 'note'),
    date: cell(row, 'date'),
    links: (indexes.linksByVersion.get(cell(row, 'id')) ?? []).map((link) => ({
      url: cell(link, 'url'),
      mediaType: cell(link, 'media_type'),
    })),
  };
}

function assembleVote(
  row: CsvRow,
  indexes: BulkIndexes,
): Result<OpenStatesVoteRecord, AssemblyProblem> {
  const voteId = cell(row, 'id');
  const organizationId = cell(row, 'organization_id');
  const organizationClassification = indexes.organizationClassifications.get(organizationId);
  if (organizationClassification === undefined) {
    return err({
      kind: 'bulk-reference',
      message: `votes.csv organization_id ${organizationId} of ${voteId} is not in organizations.csv`,
    });
  }
  const motionClassification = readStringList(row, 'votes', 'motion_classification', voteId);
  if (!motionClassification.ok) {
    return motionClassification;
  }
  const countRows = indexes.countsByVote.get(voteId) ?? [];
  const counts = mapAll(countRows, (count): Result<OpenStatesVoteCountRecord, AssemblyProblem> => {
    const value = readNonNegativeInteger(count, 'voteCounts', 'value', voteId);
    return value.ok ? ok({ option: cell(count, 'option'), value: value.value }) : value;
  });
  if (!counts.ok) {
    return counts;
  }
  const peopleRows = indexes.peopleByVote.get(voteId) ?? [];
  const sourceRows = indexes.sourcesByVote.get(voteId) ?? [];
  const positions = peopleRows.map((person): OpenStatesVotePositionRecord => {
    const voterId = cell(person, 'voter_id');
    return {
      option: cell(person, 'option'),
      voterName: cell(person, 'voter_name'),
      voterPersonId: voterId === '' ? null : voterId,
    };
  });
  return ok({
    openstatesVoteId: voteId === '' ? null : voteId,
    motionText: cell(row, 'motion_text'),
    motionClassification: motionClassification.value,
    startDate: cell(row, 'start_date'),
    result: cell(row, 'result'),
    organizationClassification,
    counts: counts.value,
    positions,
    sources: sourceRows.map(toLink),
    raw: {
      adapter: BULK_RAW_ADAPTER,
      payload: { vote: row, people: peopleRows, counts: countRows, sources: sourceRows },
    },
  });
}

function assembleBill(
  bill: CsvRow,
  indexes: BulkIndexes,
): Result<OpenStatesBillRecord, AssemblyProblem> {
  const billId = cell(bill, 'id');
  const classification = readStringList(bill, 'bills', 'classification', billId);
  if (!classification.ok) {
    return classification;
  }
  const subjects = readStringList(bill, 'bills', 'subject', billId);
  if (!subjects.ok) {
    return subjects;
  }
  const sponsorshipRows = indexes.sponsorshipsByBill.get(billId) ?? [];
  const sponsorships = mapAll(sponsorshipRows, (row) => assembleSponsorship(row, billId));
  if (!sponsorships.ok) {
    return sponsorships;
  }
  const actionRows = indexes.actionsByBill.get(billId) ?? [];
  const actions = mapAll(actionRows, (row) => assembleAction(row, billId, indexes));
  if (!actions.ok) {
    return actions;
  }
  let votes: readonly OpenStatesVoteRecord[] | null = null;
  if (indexes.votesProvided) {
    const assembled = mapAll(indexes.votesByBill.get(billId) ?? [], (row) =>
      assembleVote(row, indexes),
    );
    if (!assembled.ok) {
      return assembled;
    }
    votes = assembled.value;
  }
  const abstractRows = indexes.abstractsByBill.get(billId) ?? [];
  const sourceRows = indexes.sourcesByBill.get(billId) ?? [];
  const versionRows = indexes.versionsByBill.get(billId) ?? [];
  return ok({
    openstatesBillId: billId,
    sessionIdentifier: cell(bill, 'session_identifier'),
    identifier: cell(bill, 'identifier'),
    title: cell(bill, 'title'),
    classification: classification.value,
    subjects: subjects.value,
    originOrganizationClassification: cell(bill, 'organization_classification'),
    updatedAt: indexes.generatedAt,
    openstatesUrl: null,
    sources: sourceRows.map(toLink),
    sponsorships: sponsorships.value,
    // Stable: rows sharing an order keep their CSV order (the mapper rejects repeated orders).
    actions: actions.value.toSorted((left, right) => left.order - right.order),
    versions: versionRows.map((row) => assembleVersion(row, indexes)),
    abstracts: indexes.abstractsProvided
      ? abstractRows.map((row) => ({ abstract: cell(row, 'abstract'), note: cell(row, 'note') }))
      : null,
    votes,
    fetchedAt: indexes.generatedAt,
    raw: {
      adapter: BULK_RAW_ADAPTER,
      payload: {
        bill,
        abstracts: abstractRows,
        sources: sourceRows,
        sponsorships: sponsorshipRows,
        actions: actionRows,
        versions: versionRows.map((version) => ({
          version,
          links: indexes.linksByVersion.get(cell(version, 'id')) ?? [],
        })),
      },
    },
  });
}

/**
 * Joins the tables by `bill_id`, `version_id` and `vote_event_id`; `organization_id` resolves to
 * `organizations.classification` (an unknown action organization becomes null, an unknown vote
 * organization fails the bill with `bulk-reference`). List cells are Python list reprs, `primary`
 * is `True`/`False`, `order` and `value` are non-negative integers; a bad cell fails its bill with
 * `record-schema`, as does a bill id that bills.csv repeats. `updatedAt` and `fetchedAt` are the
 * README's Generated At; `openstatesUrl` is null; `abstracts` is null on every record when the
 * archive has no bill_abstracts.csv (stored digests stay untouched), else the bill's rows. Positions, counts and sources keep their CSV
 * order; actions are sorted by `order`.
 */
export function assembleBulkBillRecords(bulk: BulkCsvTables): BulkAssembly {
  const indexes = buildIndexes(bulk);
  const billRows = rowsOf(bulk.tables.bills).toSorted(compareBillRows);
  const knownBillIds = new Set(billRows.map((row) => cell(row, 'id')));
  const records: OpenStatesBillRecord[] = [];
  const failures: BillMappingFailure[] = [];
  const seenBillIds = new Set<string>();
  for (const bill of billRows) {
    const billId = cell(bill, 'id');
    const identifier = cell(bill, 'identifier');
    if (seenBillIds.has(billId)) {
      failures.push({
        kind: 'record-schema',
        openstatesBillId: billId,
        identifier,
        message: `bills.csv repeats bill id ${billId}`,
      });
      continue;
    }
    seenBillIds.add(billId);
    const assembled = assembleBill(bill, indexes);
    if (assembled.ok) {
      records.push(assembled.value);
    } else {
      failures.push({
        kind: assembled.error.kind,
        openstatesBillId: billId,
        identifier,
        message: assembled.error.message,
      });
    }
  }
  const votesWithoutBill = rowsOf(bulk.tables.votes).filter(
    (vote) => !knownBillIds.has(cell(vote, 'bill_id')),
  ).length;
  return { records, failures, votesWithoutBill };
}
