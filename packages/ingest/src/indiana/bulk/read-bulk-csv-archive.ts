/**
 * Validates a bulk CSV archive's contents and parses its tables (design §3.5, §4.5): the README
 * (state, session, Generated At, format 2.x), then every file of `BULK_CSV_FILES` under its presence
 * rule, decoded as strict UTF-8 and checked for the columns the assembler reads. Pure: the zip has
 * already been read into memory.
 */
import { err, ok, type Result } from '@just-us/shared';
import { parseOpenStatesInstant } from '../client/instants.js';
import {
  BULK_CSV_FILE_KEYS,
  BULK_CSV_FILES,
  BULK_CSV_FORMAT_MAJOR_VERSION,
  type BulkCsvFileKey,
  bulkCsvEntryPath,
} from './bulk-csv-files.js';
import type { BulkFormatProblem } from './bulk-problems.js';
import { type CsvTable, csvToTable, parseCsv } from './csv.js';

/** The archive's README, e.g. `State: IN`, `Session: 2026`, `Generated At: …`, `CSV Format Version: 2.1`. */
export interface BulkCsvReadme {
  /** Lower-cased: 'in'. */
  readonly state: string;
  /** '2026'. */
  readonly session: string;
  /** `Generated At: 2026-09-27 23:05:57.623328` (naive UTC) → '2026-09-27T23:05:57.623Z'. */
  readonly generatedAt: string;
  /** '2.1'. */
  readonly formatVersion: string;
}

/** Every table of `BULK_CSV_FILES`; null = the file is absent, which its presence rule allows. */
export interface BulkCsvTables {
  readonly readme: BulkCsvReadme;
  readonly tables: { readonly [File in BulkCsvFileKey]: CsvTable | null };
}

/** The README's entry name, at the archive root. */
export const BULK_README_ENTRY = 'README';
/** The only state the Indiana ingest accepts. */
export const EXPECTED_BULK_STATE = 'in';

const README_FIELDS = {
  state: 'State',
  session: 'Session',
  generatedAt: 'Generated At',
  formatVersion: 'CSV Format Version',
} as const;
const README_LINE_PATTERN = /^([^:]+):\s*(.*)$/;
const LINE_BREAK_PATTERN = /\r\n|\r|\n/;
const FORMAT_VERSION_PATTERN = /^(\d+)(?:\.\d+)*$/;

/** Decodes strict UTF-8 (a BOM is dropped); null when the bytes are not valid UTF-8. */
function decodeUtf8Strictly(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) {
      return null;
    }
    throw error;
  }
}

/** The README text as it came from the archive; `state` keeps its original case. */
interface ParsedReadme extends BulkCsvReadme {
  readonly stateAsWritten: string;
}

function parseReadme(text: string): Result<ParsedReadme, BulkFormatProblem> {
  const fields = new Map<string, string>();
  for (const line of text.split(LINE_BREAK_PATTERN)) {
    const match = README_LINE_PATTERN.exec(line.trim());
    if (match !== null) {
      fields.set((match[1] ?? '').trim(), (match[2] ?? '').trim());
    }
  }
  const read = (name: string): Result<string, BulkFormatProblem> => {
    const value = fields.get(name);
    return value === undefined || value === ''
      ? err({ kind: 'readme', message: `missing "${name}"` })
      : ok(value);
  };
  const state = read(README_FIELDS.state);
  if (!state.ok) {
    return state;
  }
  if (state.value.toLowerCase() !== EXPECTED_BULK_STATE) {
    return err({
      kind: 'readme',
      message: `state is ${state.value}, expected ${EXPECTED_BULK_STATE}`,
    });
  }
  const session = read(README_FIELDS.session);
  if (!session.ok) {
    return session;
  }
  const formatVersion = read(README_FIELDS.formatVersion);
  if (!formatVersion.ok) {
    return formatVersion;
  }
  const major = FORMAT_VERSION_PATTERN.exec(formatVersion.value)?.[1];
  if (major === undefined) {
    return err({ kind: 'readme', message: `unparseable format version ${formatVersion.value}` });
  }
  if (major !== BULK_CSV_FORMAT_MAJOR_VERSION) {
    return err({
      kind: 'readme',
      message: `format version ${formatVersion.value} is not supported (expected ${BULK_CSV_FORMAT_MAJOR_VERSION}.x)`,
    });
  }
  const generatedAtText = read(README_FIELDS.generatedAt);
  if (!generatedAtText.ok) {
    return generatedAtText;
  }
  const generatedAt = parseOpenStatesInstant(generatedAtText.value);
  if (!generatedAt.ok) {
    return err({ kind: 'readme', message: `Generated At: ${generatedAt.error}` });
  }
  return ok({
    state: state.value.toLowerCase(),
    stateAsWritten: state.value,
    session: session.value,
    generatedAt: generatedAt.value,
    formatVersion: formatVersion.value,
  });
}

/**
 * The entry for one table, trying the README's spelling of the state first, then lower and upper
 * case (the 2026 export writes `IN/2026/IN_2026_bills.csv`).
 */
function findTableEntry(
  entries: ReadonlyMap<string, Uint8Array>,
  readme: ParsedReadme,
  suffix: string,
): { readonly path: string; readonly bytes: Uint8Array } | null {
  const spellings = [...new Set([readme.stateAsWritten, readme.state, readme.state.toUpperCase()])];
  for (const state of spellings) {
    const path = bulkCsvEntryPath(state, readme.session, suffix);
    const bytes = entries.get(path);
    if (bytes !== undefined) {
      return { path, bytes };
    }
  }
  return null;
}

function parseTable(
  path: string,
  bytes: Uint8Array,
  requiredColumns: readonly string[],
): Result<CsvTable, BulkFormatProblem> {
  const text = decodeUtf8Strictly(bytes);
  if (text === null) {
    return err({ kind: 'encoding', file: path });
  }
  const records = parseCsv(text);
  if (!records.ok) {
    return err({ kind: 'csv-syntax', file: path, problem: records.error });
  }
  const table = csvToTable(records.value);
  if (!table.ok) {
    return err({ kind: 'csv-syntax', file: path, problem: table.error });
  }
  const missingColumns = requiredColumns.filter((column) => !table.value.header.includes(column));
  if (missingColumns.length > 0) {
    return err({ kind: 'missing-columns', file: path, columns: missingColumns });
  }
  return table;
}

/**
 * Reads the README and every table the ingest needs from an archive's entries. Problems, in the
 * order they are checked: `readme` (missing, unparseable, a state other than `in`, a format major
 * version other than 2), then per file in `BULK_CSV_FILES` order `missing-file` (an `always` file,
 * or a `with-votes` file while `votes.csv` is present), `encoding` (not UTF-8), `csv-syntax`, and
 * `missing-columns`. Absent optional files, and `with-votes` files when `votes.csv` is absent, are
 * null.
 */
export function readBulkCsvArchive(
  entries: ReadonlyMap<string, Uint8Array>,
): Result<BulkCsvTables, BulkFormatProblem> {
  const readmeBytes = entries.get(BULK_README_ENTRY);
  if (readmeBytes === undefined) {
    return err({ kind: 'readme', message: 'README is missing' });
  }
  const readmeText = decodeUtf8Strictly(readmeBytes);
  if (readmeText === null) {
    return err({ kind: 'encoding', file: BULK_README_ENTRY });
  }
  const readme = parseReadme(readmeText);
  if (!readme.ok) {
    return readme;
  }
  const votesPresent = findTableEntry(entries, readme.value, BULK_CSV_FILES.votes.suffix) !== null;
  const tables: (readonly [BulkCsvFileKey, CsvTable | null])[] = [];
  for (const key of BULK_CSV_FILE_KEYS) {
    const file = BULK_CSV_FILES[key];
    const entry = findTableEntry(entries, readme.value, file.suffix);
    const required = file.presence === 'always' || (file.presence === 'with-votes' && votesPresent);
    if (entry === null || (file.presence === 'with-votes' && !votesPresent)) {
      if (required) {
        return err({
          kind: 'missing-file',
          file: bulkCsvEntryPath(readme.value.stateAsWritten, readme.value.session, file.suffix),
        });
      }
      tables.push([key, null]);
      continue;
    }
    const table = parseTable(entry.path, entry.bytes, file.columns);
    if (!table.ok) {
      return table;
    }
    tables.push([key, table.value]);
  }
  const { state, session, generatedAt, formatVersion } = readme.value;
  return ok({
    readme: { state, session, generatedAt, formatVersion },
    // Every key of BULK_CSV_FILES was pushed exactly once above.
    tables: Object.fromEntries(tables) as BulkCsvTables['tables'],
  });
}
