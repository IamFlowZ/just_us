/**
 * Command-level acceptance tests: AC1 (`--session` defaults to the active session), AC6
 * (`--since` issues BOTH `updated_since` and `action_since` and unions the results; `--full`
 * ignores the watermark; the 2026 session backfills within budget), AC7 (quota stop exits 75; the
 * daily budget is seeded from `ingest_runs` and persisted), the attack-list item "`--dry-run` making
 * zero writes", and "never log the API key" end to end. Every scenario replays the 11 recorded
 * fixtures or uses the in-memory fake client; nothing here ever calls the real Open States API.
 */
import { bills, ingestRuns, legislativeSessions, legislators, seedAll, votes } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { HttpDailyBudgetExhaustedError, KNOWN_HOSTS } from '@just-us/shared';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { EXIT_CODES } from '../constants.js';
import {
  findLastSuccessfulWatermark,
  finishIngestRun,
  startIngestRun,
  sumApiRequestsSince,
} from '../support/ingest-run-log.js';
import { createFakeOpenStates, type FakeOpenStates } from '../test-support/fake-open-states.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  BULK_TRIMMED_ARCHIVE_PATH,
  RECORDED_BILL_IDENTIFIERS,
  TEST_API_KEY,
} from '../test-support/recorded-fixtures.js';
import { startOfUtcDay } from './daily-budget.js';
import { renderIndianaIngestReport } from './indiana-report.js';

const access = useTestDatabase();

beforeEach(async () => {
  await seedAll(access.db);
});

const NOW = '2026-09-27T12:00:00.000Z';
const SENATE_ORG = { id: 'org-senate', name: 'Senate', classification: 'upper' } as const;

function minimalBillDto(identifier: string, ocdId: string): OpenStatesBillDto {
  return {
    id: ocdId,
    session: '2026',
    identifier,
    title: `Test bill ${identifier}`,
    from_organization: SENATE_ORG,
    classification: ['bill'],
    subject: [],
    updated_at: '2026-01-01T00:00:00.000Z',
    openstates_url: '',
    abstracts: [],
    sources: [],
    sponsorships: [],
    actions: [],
    versions: [],
    votes: [],
  };
}

describe('runIndianaIngest / AC1: --session defaults to the active session', () => {
  it('with no --session flag, the bills step scope is the real derived active session (2026)', async () => {
    const { report } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { bill: [...RECORDED_BILL_IDENTIFIERS] },
    });
    expect(report.session).toBe('2026');
    expect(report.bills.scope).toBe('indiana:bills:2026');
    expect(report.sessions.status).toBe('succeeded');
    expect(report.people.status).toBe('succeeded');
  });

  it('never logs the API key anywhere in the rendered report or the requests it made', async () => {
    const { report, replay } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { bill: [...RECORDED_BILL_IDENTIFIERS] },
    });
    const rendered = renderIndianaIngestReport(report);
    expect(rendered).not.toContain(TEST_API_KEY.reveal());
    for (const request of replay.requests()) {
      expect(request.headers.get('x-api-key')).toBe(TEST_API_KEY.reveal());
      expect(request.url.toString()).not.toContain(TEST_API_KEY.reveal());
    }
  });
});

describe('runIndianaIngest / AC6: incremental issues BOTH updated_since and action_since', () => {
  it('queries both streams, in order, and dedupes a bill present in both without double-counting', async () => {
    const shared = minimalBillDto('HB 9101', 'ocd-bill/00000000-0000-0000-0000-000000000101');
    const onlyInUpdated = minimalBillDto(
      'HB 9102',
      'ocd-bill/00000000-0000-0000-0000-000000000102',
    );
    const onlyInAction = minimalBillDto('HB 9103', 'ocd-bill/00000000-0000-0000-0000-000000000103');
    let fake: FakeOpenStates | undefined;

    const { report } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { since: '2026-09-01' },
      openStates: (meter) => {
        fake = createFakeOpenStates(meter, {
          bills: (query) => {
            if (query.kind === 'updated-since') {
              return [[shared, onlyInUpdated]];
            }
            if (query.kind === 'action-since') {
              return [[shared, onlyInAction]];
            }
            return [[]];
          },
        });
        return fake.client;
      },
    });

    expect(fake?.billQueries().map((query) => query.kind)).toEqual([
      'updated-since',
      'action-since',
    ]);
    const updatedQuery = fake?.billQueries().find((query) => query.kind === 'updated-since');
    if (updatedQuery?.kind === 'updated-since') {
      expect(updatedQuery.updatedSince.toISOString()).toBe('2026-09-01T00:00:00.000Z');
    }
    expect(report.bills.counts.fetched).toBe(4); // 2 items per stream x 2 streams
    expect(report.bills.counts.duplicatesInRun).toBe(1); // the shared bill, seen twice
    expect(report.bills.counts.inserted).toBe(3); // shared + onlyInUpdated + onlyInAction

    const storedBills = await access.db.select().from(bills);
    expect(storedBills.map((row) => row.identifier).sort()).toEqual([
      'HB 9101',
      'HB 9102',
      'HB 9103',
    ]);
  });

  it('--full rescans the whole session and ignores any prior watermark', async () => {
    const scope = 'indiana:bills:2026';
    const priorRunId = await startIngestRun(access.db, {
      source: 'openstates',
      scope,
      since: new Date('2026-09-01T00:00:00Z'),
      startedAt: new Date('2026-09-20T00:00:00Z'),
    });
    await finishIngestRun(access.db, priorRunId, {
      status: 'succeeded',
      finishedAt: new Date('2026-09-20T00:05:00Z'),
      // apiRequests lives outside the base IngestRunCounts type (see recordIngestRunApiRequests,
      // which merges it via a raw jsonb expression); it is irrelevant to this test's assertions.
      counts: {},
      watermark: new Date('2026-09-20T00:00:00Z'),
      error: null,
    });
    expect(await findLastSuccessfulWatermark(access.db, scope)).not.toBeNull();

    let fake: FakeOpenStates | undefined;
    const { report } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { full: true },
      openStates: (meter) => {
        fake = createFakeOpenStates(meter, {
          bills: () => [[minimalBillDto('HB 1', 'ocd-bill/00000000-0000-0000-0000-000000000001')]],
        });
        return fake.client;
      },
    });
    expect(report.mode).toBe('full');
    expect(fake?.billQueries()).toEqual([{ kind: 'session', session: '2026' }]);
  });
});

describe('runIndianaIngest / AC7: quota stop exits 75 and never records a watermark', () => {
  it('stops cleanly mid-scan on our exhausted daily budget, exit 75, no watermark, and the next run is unaffected', async () => {
    const exhausted = new HttpDailyBudgetExhaustedError({
      host: KNOWN_HOSTS.openStates,
      limit: 250,
      used: 250,
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    const scope = 'indiana:bills:2026';
    const before = await findLastSuccessfulWatermark(access.db, scope);

    const { report } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { full: true },
      openStates: (meter) =>
        createFakeOpenStates(meter, {
          bills: () => [
            [minimalBillDto('HB 1', 'ocd-bill/00000000-0000-0000-0000-000000000001')],
            [minimalBillDto('HB 2', 'ocd-bill/00000000-0000-0000-0000-000000000002')],
            [minimalBillDto('HB 3', 'ocd-bill/00000000-0000-0000-0000-000000000003')],
          ],
          // jurisdiction(1) + 4 people pages(2-5) + bills page 1(6) succeed; bills page 2(7) throws.
          failAtRequest: { number: 7, error: exhausted },
        }).client,
    });

    expect(report.exitCode).toBe(EXIT_CODES.retryLater);
    expect(report.stop).toEqual({
      kind: 'client-daily-budget',
      resetsAt: '2026-09-28T00:00:00.000Z',
    });
    expect(report.bills.status).toBe('stopped');
    expect(report.bills.watermark).toBeNull();

    const runRows = await access.db.select().from(ingestRuns).where(eq(ingestRuns.scope, scope));
    const stoppedRow = runRows.find((row) => row.status === 'failed');
    expect(stoppedRow?.error).toMatch(/^OPENSTATES_QUOTA_STOP/);
    expect(stoppedRow?.watermark).toBeNull();

    const after = await findLastSuccessfulWatermark(access.db, scope);
    expect(after).toBe(before); // unchanged: the stopped run never moved it
  });

  it("seeds today's budget from prior ingest_runs and persists new usage back into ingest_runs", async () => {
    const usedBefore = await sumApiRequestsSince(
      access.db,
      'openstates',
      startOfUtcDay(new Date(NOW)),
    );
    expect(usedBefore).toBe(0);

    const first = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { bill: [...RECORDED_BILL_IDENTIFIERS] },
      usedBeforeRun: usedBefore,
    });
    expect(first.report.budget.usedBeforeRun).toBe(0);
    expect(first.report.budget.usedThisRun).toBeGreaterThan(0);

    const usedAfterFirst = await sumApiRequestsSince(
      access.db,
      'openstates',
      startOfUtcDay(new Date(NOW)),
    );
    expect(usedAfterFirst).toBe(first.report.budget.usedThisRun);

    const second = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { bill: [...RECORDED_BILL_IDENTIFIERS] },
      usedBeforeRun: usedAfterFirst,
    });
    expect(second.report.budget.usedBeforeRun).toBe(usedAfterFirst);
  });
});

describe('runIndianaIngest (attack list): --dry-run makes zero writes', () => {
  it('writes nothing to any table and creates no ingest_runs rows, even though it still fetches and maps', async () => {
    const beforeSessions = await access.db.select().from(legislativeSessions);
    const beforeLegislators = await access.db.select().from(legislators);
    const beforeBills = await access.db.select().from(bills);
    const beforeVotes = await access.db.select().from(votes);
    const beforeRuns = await access.db.select().from(ingestRuns);
    expect(beforeRuns).toHaveLength(0);

    const { report } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { dryRun: true, bill: [...RECORDED_BILL_IDENTIFIERS] },
    });
    expect(report.dryRun).toBe(true);
    // The report still shows real mapping-level activity (it fetched and mapped, just didn't write).
    expect(report.bills.counts.fetched).toBeGreaterThan(0);

    const afterSessions = await access.db.select().from(legislativeSessions);
    const afterLegislators = await access.db.select().from(legislators);
    const afterBills = await access.db.select().from(bills);
    const afterVotes = await access.db.select().from(votes);
    const afterRuns = await access.db.select().from(ingestRuns);

    // Row-for-row digests unchanged: same rows, same values, for every table an ingest run touches.
    expect(afterSessions).toEqual(beforeSessions);
    expect(afterLegislators).toEqual(beforeLegislators);
    expect(afterBills).toEqual(beforeBills);
    expect(afterVotes).toEqual(beforeVotes);
    expect(afterRuns).toHaveLength(0); // dry runs write no ingest_runs rows at all, marked or otherwise
  });

  it('every step reports runId null in a dry run', async () => {
    const { report } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { dryRun: true, bill: [...RECORDED_BILL_IDENTIFIERS] },
    });
    expect(report.sessions.runId).toBeNull();
    expect(report.people.runId).toBeNull();
    expect(report.bills.runId).toBeNull();
  });
});

describe('runIndianaIngest / AC6: the real bulk archive loads end to end and is idempotent', () => {
  it('loads the three real bills (with their real votes) from the trimmed 2026 bulk archive', async () => {
    const { report } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(report.mode).toBe('bulk');
    expect(report.bills.status).toBe('succeeded');
    expect(report.bills.counts.inserted).toBe(3); // the archive was trimmed to exactly these 3 bills
    expect(report.bills.counts.votesInserted).toBeGreaterThan(0);

    const storedBills = await access.db.select({ identifier: bills.identifier }).from(bills);
    const identifiers = storedBills.map((row) => row.identifier).sort();
    expect(identifiers).toEqual([...RECORDED_BILL_IDENTIFIERS].sort());
  });

  it('a second load of the same bulk archive is idempotent (no new inserts)', async () => {
    await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    const before = await access.db.select().from(bills);
    const { report } = await runHarnessedIngest(access.db, {
      now: NOW,
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(report.bills.counts.inserted).toBe(0);
    const after = await access.db.select().from(bills);
    expect(after).toEqual(before);
  });
});
