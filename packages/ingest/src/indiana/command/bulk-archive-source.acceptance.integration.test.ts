/**
 * Acceptance test for the attack-list item "a truncated zip (typed error, no partial writes)" at the
 * command level: a bad `--from-bulk` archive must be rejected before any database write or Open
 * States request. The bulk stale guard and bulk-then-API idempotency requirements are already
 * covered by bulk/bulk-end-to-end.acceptance.integration.test.ts (kept there rather than duplicated
 * here); the pure zip/CSV-level truncation cases live in bulk/bulk-adversarial.acceptance.test.ts.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bills, ingestRuns, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { EXIT_CODES } from '../constants.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import { BULK_TRIMMED_ARCHIVE_PATH } from '../test-support/recorded-fixtures.js';

const access = useTestDatabase();

beforeEach(async () => {
  await seedAll(access.db);
});

const NOW = '2026-09-27T12:00:00.000Z';

describe('a truncated bulk archive (attack list): typed error, no partial writes', () => {
  it('is rejected before any Open States request or any database write', async () => {
    const original = readFileSync(BULK_TRIMMED_ARCHIVE_PATH);
    const truncatedPath = join(tmpdir(), `in-2026-truncated-${Date.now()}.zip`);
    writeFileSync(truncatedPath, original.subarray(0, original.length - 200));
    try {
      const { report } = await runHarnessedIngest(access.db, {
        now: NOW,
        flags: { fromBulk: truncatedPath },
      });
      expect(report.exitCode).toBe(EXIT_CODES.failure);
      expect(report.bills.status).toBe('failed');
      expect(report.bills.error).toContain('OPENSTATES_BULK_ARCHIVE');

      const storedBills = await access.db.select().from(bills);
      expect(storedBills).toHaveLength(0);
      const runRows = await access.db.select().from(ingestRuns);
      expect(runRows).toHaveLength(0); // rejected before any step's run row was even started
    } finally {
      rmSync(truncatedPath);
    }
  });
});
