/**
 * Loads the read models' recorded fixtures (src/server/read-models/fixtures/, written by
 * `just web-record-read-model-fixtures` from the dev database). JSON has no Date, so the timestamptz
 * columns the queries return as Date are revived by name; everything else is as recorded.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { BillPageRows } from '../server/read-models/query-bill-page-rows.js';
import type { LegislatorPageRows } from '../server/read-models/query-legislator-page-rows.js';
import type { VotePageRows } from '../server/read-models/query-vote-page-rows.js';

const FIXTURES_DIRECTORY = new URL('../server/read-models/fixtures/', import.meta.url);

/** Row fields that are `timestamptz` (Date) in query results. */
const INSTANT_FIELDS: ReadonlySet<string> = new Set(['actedAt', 'generatedAt', 'votedAt']);

const fixtureFileSchema = z.object({
  // Rows come from the dev database; a stored value with no dev example (an unfetched bill's listing
  // raw) is copied from another recorded fixture and names it in `copiedFrom`.
  header: z.union([
    z.object({ recordedAt: z.string(), database: z.literal('justus') }),
    z.object({ recordedAt: z.string(), database: z.null(), copiedFrom: z.string().min(1) }),
  ]),
});

function reviveInstants(key: string, value: unknown): unknown {
  return INSTANT_FIELDS.has(key) && typeof value === 'string' ? new Date(value) : value;
}

/** Reads one fixture file (path relative to fixtures/), checking its header. */
export function readReadModelFixture(relativePath: string): Readonly<Record<string, unknown>> {
  const text = readFileSync(fileURLToPath(new URL(relativePath, FIXTURES_DIRECTORY)), 'utf8');
  const parsed: unknown = JSON.parse(text, reviveInstants);
  fixtureFileSchema.parse(parsed);
  return parsed as Readonly<Record<string, unknown>>;
}

// The row files were written from these exact types by the recorder; the header check above is the
// boundary, and the assemblers' own tests exercise every field.
export function loadLegislatorPageRows(): LegislatorPageRows {
  return readReadModelFixture('rows/legislator-page-rows.json')['rows'] as LegislatorPageRows;
}

export function loadBillPageRows(): BillPageRows {
  return readReadModelFixture('rows/bill-page-rows.json')['rows'] as BillPageRows;
}

export function loadVotePageRows(): VotePageRows {
  return readReadModelFixture('rows/vote-page-rows.json')['rows'] as VotePageRows;
}

/** A recorded stored-json map: `{ <key>: <stored value> }` under `property`. */
export function loadStoredJson(
  fileName: string,
  property: string,
): Readonly<Record<string, unknown>> {
  return z
    .record(z.string(), z.unknown())
    .parse(readReadModelFixture(`stored-json/${fileName}`)[property]);
}
