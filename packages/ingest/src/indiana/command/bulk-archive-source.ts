/**
 * Step 0 of a bulk run (design §4.5): read and validate the archive before any Open States request,
 * so a bad file costs no quota. A path is read from disk; a URL (https on data.openstates.org only)
 * goes through the HttpClient, whose policy for that host has no daily budget.
 */

import type { DatabaseExecutor } from '@just-us/db';
import { createIngestRunStore } from '../../common/ingest-run-store.js';
import { assembleBulkBillRecords, type BulkAssembly } from '../bulk/assemble-bulk-bill-records.js';
import { type BulkCsvReadme, readBulkCsvArchive } from '../bulk/read-bulk-csv-archive.js';
import { readZipArchive } from '../bulk/zip-archive.js';
import { indianaBillsScope } from '../constants.js';
import {
  OpenStatesBulkArchiveError,
  OpenStatesBulkArchiveStaleError,
  OpenStatesBulkFormatError,
  OpenStatesBulkSessionMismatchError,
  OpenStatesBulkSourceError,
} from '../errors.js';
import type { BulkSource } from './indiana-options.js';
import type { IndianaIngestDependencies } from './ingest-context.js';

/** A validated archive, assembled into records. */
export interface LoadedBulkArchive {
  readonly readme: BulkCsvReadme;
  readonly assembly: BulkAssembly;
}

async function readArchiveBytes(
  dependencies: IndianaIngestDependencies,
  source: BulkSource,
): Promise<Uint8Array> {
  if (source.kind === 'path') {
    try {
      return await dependencies.readLocalFile(source.path);
    } catch (error) {
      throw new OpenStatesBulkSourceError(source.path, 'the file cannot be read', error);
    }
  }
  const response = await dependencies.http.getBytes(source.url);
  if (!response.ok) {
    throw new OpenStatesBulkSourceError(
      source.url.href,
      `the download returned HTTP ${response.error.meta.status} (${response.error.kind})`,
    );
  }
  return response.value.value;
}

/**
 * Bytes → zip entries → README and tables → records. Throws OpenStatesBulkSourceError,
 * OpenStatesBulkArchiveError, OpenStatesBulkFormatError, or OpenStatesBulkSessionMismatchError
 * when `requestedSession` disagrees with the README's session.
 */
export async function loadBulkArchive(
  dependencies: IndianaIngestDependencies,
  source: BulkSource,
  requestedSession: string | undefined,
): Promise<LoadedBulkArchive> {
  const bytes = await readArchiveBytes(dependencies, source);
  const entries = readZipArchive(bytes);
  if (!entries.ok) {
    throw new OpenStatesBulkArchiveError(entries.error);
  }
  const tables = readBulkCsvArchive(entries.value);
  if (!tables.ok) {
    throw new OpenStatesBulkFormatError(tables.error);
  }
  const { readme } = tables.value;
  if (requestedSession !== undefined && requestedSession !== readme.session) {
    throw new OpenStatesBulkSessionMismatchError(readme.session, requestedSession);
  }
  return { readme, assembly: assembleBulkBillRecords(tables.value) };
}

/**
 * Refuses an archive generated before its session's bills watermark (OpenStatesBulkArchiveStaleError):
 * it would overwrite what later runs loaded, marking later votes removed, and move the watermark
 * back. An archive exactly at the watermark (the same archive again) is accepted. Reads the database
 * only, so a stale file costs no request.
 */
export async function assertBulkArchiveNotStale(
  executor: DatabaseExecutor,
  readme: BulkCsvReadme,
): Promise<void> {
  // Reads only: the clock is never consulted.
  const watermark = await createIngestRunStore(executor, {
    now: () => Date.parse(readme.generatedAt),
  }).lastSuccessfulWatermark('openstates', indianaBillsScope(readme.session));
  if (watermark !== null && Date.parse(readme.generatedAt) < watermark.getTime()) {
    throw new OpenStatesBulkArchiveStaleError({
      session: readme.session,
      generatedAt: readme.generatedAt,
      watermark: watermark.toISOString(),
    });
  }
}
