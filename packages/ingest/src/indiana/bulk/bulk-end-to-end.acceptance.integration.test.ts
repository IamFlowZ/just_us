/**
 * Acceptance tests for the bulk backfill path end to end (design §4.5), derived independently of the
 * implementer's own tests: the card's attack-list item "the bulk stale guard (older bulk export than
 * the API watermark)", and the idempotency requirement "bulk then API = identical ids" (independent
 * of the implementer's own test). Uses the real trimmed 2026 session zip fixture and the real
 * recorded API fixtures; zero live HTTP either way.
 */
import { bills, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { loadBillBundle } from '../load/load-bill-bundle.js';
import { mapBillRecord } from '../map/map-bill.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import { buildVoterDirectory } from '../resolve/voter-directory.js';
import { readSession2026Id } from '../test-support/bill-bundles.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  BULK_TRIMMED_ARCHIVE_PATH,
  RECORDED_BILL_IDENTIFIERS,
  recordedBill,
} from '../test-support/recorded-fixtures.js';

const NOW = '2026-09-28T12:00:00.000Z';

function definedRow<T>(rows: readonly T[], message: string): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error(message);
  }
  return row;
}

/**
 * A stand-in for "the API already refreshed this bill after the bulk snapshot": the REAL recorded
 * HB 1065 (so its `id` matches the same bill in the trimmed bulk archive, the natural key the stale
 * guard keys on), with only its title and updated_at overridden to something newer than the trimmed
 * archive's "Generated At" (2026-09-27 23:05:57).
 */
function apiRefreshedHb1065(): OpenStatesBillDto {
  return {
    ...recordedBill('HB 1065'),
    title: 'API-REFRESHED TITLE (newer than the bulk snapshot)',
    updated_at: '2026-09-28T00:00:00.000Z',
  };
}

describe('bulk end-to-end acceptance: the stale guard and bulk-then-API idempotency', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('the stale guard: a bill the API already refreshed after the bulk snapshot is left untouched by an older --from-bulk load', async () => {
    const sessionId = await readSession2026Id(database.db);
    const apiRecord = toBillRecordFromApi(apiRefreshedHb1065(), NOW);
    // An empty directory, not recordedDirectory(): recordedDirectory()'s legislator ids are
    // synthetic "L:<person id>" placeholders for pure-mapping tests and are not real
    // legislators.id uuids, so they cannot be written to sponsorships.legislator_id here. This
    // setup step only needs the bill row's own title/updated_at; sponsor resolution is exercised
    // elsewhere (map-bill.acceptance.test.ts, load-bill-bundle.acceptance.integration.test.ts).
    const mapped = mapBillRecord(apiRecord, {
      sessionId,
      sessionIdentifier: '2026',
      directory: buildVoterDirectory([]),
      previous: { byVote: new Map() },
    });
    if (!mapped.ok) {
      throw new Error(`test setup: HB 1065 must map cleanly: ${mapped.error.message}`);
    }
    await loadBillBundle(database.db, mapped.value, null);

    const report = await runHarnessedIngest(database.db, {
      now: NOW,
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(report.report.bills.status).toBe('succeeded');

    const [hb1065] = await database.db.select().from(bills).where(eq(bills.identifier, 'HB 1065'));
    expect(hb1065?.title).toBe('API-REFRESHED TITLE (newer than the bulk snapshot)');
    expect(report.report.bills.counts.skipped).toBeGreaterThanOrEqual(1);

    // The archive's other bills, never pre-loaded, are still loaded normally from bulk.
    const otherIdentifiers = RECORDED_BILL_IDENTIFIERS.filter(
      (identifier) => identifier !== 'HB 1065',
    );
    for (const identifier of otherIdentifiers) {
      const rows = await database.db.select().from(bills).where(eq(bills.identifier, identifier));
      expect(rows.length, `${identifier} should have loaded from the bulk archive`).toBe(1);
    }
  });

  it("bulk then API converge on the same row ids (independent of the implementer's own idempotency test)", async () => {
    await runHarnessedIngest(database.db, {
      now: NOW,
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    const bulkRows = await database.db.select().from(bills);
    const bulkIdByIdentifier = new Map(bulkRows.map((row) => [row.identifier, row.id]));
    for (const identifier of RECORDED_BILL_IDENTIFIERS) {
      expect(
        bulkIdByIdentifier.has(identifier),
        `${identifier} must exist after the bulk load`,
      ).toBe(true);
    }

    const afterApi = await runHarnessedIngest(database.db, {
      now: '2026-09-29T12:00:00.000Z',
      flags: { bill: [...RECORDED_BILL_IDENTIFIERS] },
    });
    expect(afterApi.report.bills.status).toBe('succeeded');

    const apiRows = await database.db.select().from(bills);
    const apiIdByIdentifier = new Map(apiRows.map((row) => [row.identifier, row.id]));
    for (const identifier of RECORDED_BILL_IDENTIFIERS) {
      const bulkId = definedRow(
        [bulkIdByIdentifier.get(identifier) ?? ''],
        `${identifier} bulk id`,
      );
      expect(apiIdByIdentifier.get(identifier)).toBe(bulkId);
    }
    expect(apiRows).toHaveLength(bulkRows.length); // no duplicate rows created by the second (API) pass
  });
});
