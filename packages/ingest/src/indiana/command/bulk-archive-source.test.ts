import { readFileSync } from 'node:fs';
import { createHttpClient, instantClock } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  OpenStatesBulkArchiveError,
  OpenStatesBulkFormatError,
  OpenStatesBulkSessionMismatchError,
  OpenStatesBulkSourceError,
} from '../errors.js';
import { SILENT_LOGGER } from '../test-support/ingest-harness.js';
import {
  BULK_TRIMMED_ARCHIVE_PATH,
  createReplayingOpenStates,
} from '../test-support/recorded-fixtures.js';
import { loadBulkArchive } from './bulk-archive-source.js';
import { planDailyBudget } from './daily-budget.js';
import type { IndianaIngestDependencies } from './ingest-context.js';
import { createRequestMeter } from './request-meter.js';

const ARCHIVE = new Uint8Array(readFileSync(BULK_TRIMMED_ARCHIVE_PATH));
const ARCHIVE_URL = new URL(
  'https://data.openstates.org/csv/latest/IN_2026_csv_6NbxAowVmkzOZ0o9AzbUby.zip',
);

function dependencies(
  overrides: Partial<IndianaIngestDependencies> = {},
): IndianaIngestDependencies {
  const { http, openStates } = createReplayingOpenStates();
  const clock = { now: () => Date.parse('2026-09-27T12:00:00Z') };
  return {
    db: {} as IndianaIngestDependencies['db'],
    http,
    openStates,
    budget: planDailyBudget(0, new Date('2026-09-27T12:00:00Z')),
    requestMeter: createRequestMeter(async () => undefined, clock),
    clock,
    logger: SILENT_LOGGER,
    readLocalFile: async () => ARCHIVE,
    ...overrides,
  };
}

function httpServing(status: number, body: Uint8Array | null): IndianaIngestDependencies['http'] {
  return createHttpClient({
    clock: instantClock(Date.parse('2026-09-27T12:00:00Z')),
    fetch: async () =>
      new Response(body, { status, headers: { 'content-type': 'application/zip' } }),
  });
}

describe('loadBulkArchive', () => {
  it('reads a local archive: README session and generation time, records sorted by identifier', async () => {
    const loaded = await loadBulkArchive(
      dependencies(),
      { kind: 'path', path: BULK_TRIMMED_ARCHIVE_PATH },
      undefined,
    );
    expect(loaded.readme).toMatchObject({
      state: 'in',
      session: '2026',
      generatedAt: '2026-09-27T23:05:57.623Z',
    });
    expect(loaded.assembly.records.map((record) => record.identifier)).toEqual([
      'HB 1032',
      'HB 1065',
      'SB 164',
    ]);
    expect(loaded.assembly.failures).toEqual([]);
  });

  it('downloads an archive URL through the HttpClient (no Open States budget)', async () => {
    const loaded = await loadBulkArchive(
      dependencies({ http: httpServing(200, ARCHIVE) }),
      { kind: 'url', url: ARCHIVE_URL },
      '2026',
    );
    expect(loaded.assembly.records).toHaveLength(3);
  });

  it('maps every problem to its typed error', async () => {
    await expect(
      loadBulkArchive(
        dependencies({ readLocalFile: async () => Promise.reject(new Error('ENOENT')) }),
        { kind: 'path', path: '/missing.zip' },
        undefined,
      ),
    ).rejects.toThrow(OpenStatesBulkSourceError);
    await expect(
      loadBulkArchive(
        dependencies({ http: httpServing(404, null) }),
        { kind: 'url', url: ARCHIVE_URL },
        undefined,
      ),
    ).rejects.toThrow(OpenStatesBulkSourceError);
    await expect(
      loadBulkArchive(
        dependencies({ readLocalFile: async () => new TextEncoder().encode('not a zip') }),
        { kind: 'path', path: 'x.zip' },
        undefined,
      ),
    ).rejects.toThrow(OpenStatesBulkArchiveError);
    const readmeOnly = new Uint8Array(
      readFileSync(BULK_TRIMMED_ARCHIVE_PATH.replace('trimmed.zip', 'duplicate-entry.zip')),
    );
    await expect(
      loadBulkArchive(
        dependencies({ readLocalFile: async () => readmeOnly }),
        { kind: 'path', path: 'x.zip' },
        undefined,
      ),
    ).rejects.toThrow(OpenStatesBulkArchiveError);
    await expect(
      loadBulkArchive(dependencies(), { kind: 'path', path: 'x.zip' }, '2025'),
    ).rejects.toThrow(OpenStatesBulkSessionMismatchError);
    // A real README with no tables: the exporter's layout, but bills.csv is missing.
    const readmeWithoutTables = new Uint8Array(
      readFileSync(BULK_TRIMMED_ARCHIVE_PATH.replace('trimmed.zip', 'readme-only.zip')),
    );
    await expect(
      loadBulkArchive(
        dependencies({ readLocalFile: async () => readmeWithoutTables }),
        { kind: 'path', path: 'x.zip' },
        undefined,
      ),
    ).rejects.toThrow(OpenStatesBulkFormatError);
  });
});
