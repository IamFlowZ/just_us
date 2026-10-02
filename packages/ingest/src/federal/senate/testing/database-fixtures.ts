/**
 * Test support for integration tests: rows other cards own (M1-04 creates federal legislators),
 * inserted directly so the Senate step has something to link to.
 */
import { type Database, legislatorIdentifiers, legislators } from '@just-us/db';
import { createLogger, type Logger } from '@just-us/shared';

/** A federal legislator as M1-04's members step would store it (the fields the Senate step reads). */
export interface TestFederalLegislator {
  readonly bioguideId: string;
  readonly slug: string;
  readonly displayName: string;
}

/** Indiana's senators and one House member (enough for every crosswalk branch). */
export const TEST_INDIANA_LEGISLATORS = [
  { bioguideId: 'Y000064', slug: 'todd-young', displayName: 'Todd Young' },
  { bioguideId: 'B001299', slug: 'jim-banks', displayName: 'Jim Banks' },
  { bioguideId: 'C001072', slug: 'andre-carson', displayName: 'André Carson' },
] as const satisfies readonly TestFederalLegislator[];

/**
 * Inserts `congress_gov` federal legislators with their 'bioguide' identifier rows, as M1-04's
 * members step writes them (in one transaction); returns bioguide → id. The Senate step resolves
 * bioguide ids through `legislator_identifiers` (M1-08), never through `legislators.source_id`.
 */
export async function insertFederalLegislators(
  db: Database,
  rows: readonly TestFederalLegislator[] = TEST_INDIANA_LEGISLATORS,
): Promise<ReadonlyMap<string, string>> {
  const inserted = await db
    .insert(legislators)
    .values(
      rows.map((row) => ({
        level: 'federal' as const,
        source: 'congress_gov' as const,
        sourceId: row.bioguideId,
        slug: row.slug,
        displayName: row.displayName,
        isActive: true,
      })),
    )
    .returning({ id: legislators.id, bioguideId: legislators.sourceId });
  if (inserted.length > 0) {
    await db.insert(legislatorIdentifiers).values(
      inserted.map((row) => ({
        legislatorId: row.id,
        scheme: 'bioguide',
        value: row.bioguideId,
      })),
    );
  }
  return new Map(inserted.map((row) => [row.bioguideId, row.id]));
}

/** Inserts 'lis' identifiers directly: [[lis id, legislator id], …]. */
export async function insertLisIdentifiers(
  db: Database,
  pairs: readonly (readonly [string, string])[],
): Promise<void> {
  if (pairs.length === 0) {
    return;
  }
  await db
    .insert(legislatorIdentifiers)
    .values(pairs.map(([value, legislatorId]) => ({ legislatorId, scheme: 'lis', value })));
}

/** One captured log line: pino's `msg` plus whatever fields the call logged. */
export interface CapturedLogLine {
  readonly msg?: unknown;
  readonly key?: unknown;
  readonly level?: unknown;
  readonly [field: string]: unknown;
}

/** A logger whose JSON lines tests can inspect. */
export interface CapturingLogger {
  readonly logger: Logger;
  readonly records: () => readonly CapturedLogLine[];
}

/** Captures every line at debug and above. */
export function createCapturingLogger(): CapturingLogger {
  const lines: CapturedLogLine[] = [];
  const logger = createLogger({
    level: 'debug',
    destination: {
      write: (line: string): void => {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'object' && parsed !== null) {
          lines.push(Object.fromEntries(Object.entries(parsed)));
        }
      },
    },
  });
  return { logger, records: () => [...lines] };
}
