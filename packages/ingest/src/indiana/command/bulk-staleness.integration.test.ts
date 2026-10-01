/**
 * Bulk staleness: the per-bill guard compares `detail_fetched_at`, because a new vote never changes a
 * bill's `updated_at`; an archive generated before the bills watermark is refused before any request
 * or write, so it can neither mark later votes removed nor move the watermark back.
 */
import { bills, ingestRuns, seedAll, votes } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { EXIT_CODES } from '../constants.js';
import { loadBillBundle } from '../load/load-bill-bundle.js';
import {
  findLastSuccessfulWatermark,
  finishIngestRun,
  startIngestRun,
} from '../support/ingest-run-log.js';
import { bundleOf, readSession2026Id } from '../test-support/bill-bundles.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import { BULK_TRIMMED_ARCHIVE_PATH, recordedBill } from '../test-support/recorded-fixtures.js';

/** The trimmed archive's README "Generated At". */
const ARCHIVE_GENERATED_AT = '2026-09-27T23:05:57.623Z';
const AFTER_THE_ARCHIVE = '2026-09-28T12:00:00.000Z';
const BILLS_SCOPE = 'indiana:bills:2026';
const LATER_ROLL_CALL_KEY = 'in:2026:house:rc:999';

/**
 * HB 1065 as the API served it after the archive was generated (synthetic): the recorded bill plus
 * a later House roll call, with `updated_at` unchanged, as upstream leaves it when a vote is added.
 */
function hb1065WithLaterRollCall(): OpenStatesBillDto {
  const hb1065 = recordedBill('HB 1065');
  const [houseVote] = hb1065.votes.filter((vote) =>
    vote.sources.some((source) => source.url.endsWith('HB1065.168_H.pdf')),
  );
  if (houseVote === undefined) {
    throw new Error('HB 1065 has House roll call 168');
  }
  const laterVote = {
    ...houseVote,
    id: 'ocd-vote/00000000-0000-4000-8000-000000000999',
    sources: houseVote.sources.map((source) => ({
      ...source,
      url: source.url.replace('HB1065.168_H.pdf', 'HB1065.999_H.pdf'),
    })),
  };
  return { ...hb1065, votes: [...hb1065.votes, laterVote] };
}

describe('bulk staleness', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('skips a bill the API fetched after the archive was generated, so a vote the archive lacks stays live', async () => {
    const sessionId = await readSession2026Id(database.db);
    const hb1065 = hb1065WithLaterRollCall();
    // The stored updated_at predates the archive: comparing it would let the archive through.
    expect(Date.parse(hb1065.updated_at)).toBeLessThan(Date.parse(ARCHIVE_GENERATED_AT));
    await loadBillBundle(
      database.db,
      bundleOf(hb1065, sessionId, { fetchedAt: AFTER_THE_ARCHIVE }),
      null,
    );

    const { report } = await runHarnessedIngest(database.db, {
      now: '2026-09-28T13:00:00.000Z',
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(report.bills.status).toBe('succeeded');
    expect(report.bills.counts).toMatchObject({ skipped: 1, votesRemoved: 0 });
    const [later] = await database.db
      .select({ removedAt: votes.removedAt })
      .from(votes)
      .where(eq(votes.sourceId, LATER_ROLL_CALL_KEY));
    expect(later).toEqual({ removedAt: null });
  });

  it('refuses an archive generated before the bills watermark: no request, nothing written, watermark kept', async () => {
    const watermark = new Date('2026-09-28T00:00:00.000Z');
    const runId = await startIngestRun(database.db, {
      source: 'openstates',
      scope: BILLS_SCOPE,
      since: null,
      startedAt: new Date('2026-09-28T01:00:00.000Z'),
    });
    await finishIngestRun(database.db, runId, {
      status: 'succeeded',
      finishedAt: new Date('2026-09-28T01:05:00.000Z'),
      counts: {},
      watermark,
      error: null,
    });

    const { report, replay } = await runHarnessedIngest(database.db, {
      now: AFTER_THE_ARCHIVE,
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(report.exitCode).toBe(EXIT_CODES.failure);
    expect(report.bills).toMatchObject({
      scope: BILLS_SCOPE,
      status: 'failed',
      error: expect.stringMatching(/^OPENSTATES_BULK_ARCHIVE_STALE: /),
    });
    expect(replay.requests()).toHaveLength(0);
    expect(await database.db.select().from(bills)).toEqual([]);
    expect(await database.db.select().from(ingestRuns)).toHaveLength(1);
    expect(await findLastSuccessfulWatermark(database.db, BILLS_SCOPE)).toEqual(watermark);
  });

  it('accepts the same archive again: it was generated exactly at the watermark it set', async () => {
    const first = await runHarnessedIngest(database.db, {
      now: AFTER_THE_ARCHIVE,
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(first.report.bills.watermark).toBe(ARCHIVE_GENERATED_AT);
    const again = await runHarnessedIngest(database.db, {
      now: '2026-09-28T13:00:00.000Z',
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(again.report.bills).toMatchObject({
      status: 'succeeded',
      watermark: ARCHIVE_GENERATED_AT,
      counts: { skipped: 0, failed: 0 },
    });
  });
});
