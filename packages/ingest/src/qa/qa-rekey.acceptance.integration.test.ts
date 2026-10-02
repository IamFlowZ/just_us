/**
 * M1-08 AC12 (tester): `ingest_runs.removed` includes one-time cosponsor re-keys, and QA tells them
 * apart. Real flow, no hand-written rows: H.R. 9535's `/cosponsors` page is first served without
 * Baird (so his cosponsorship is stored as `cosponsor:B001307:undated`), then as recorded (dated); the
 * second run marks the undated row removed and inserts the dated one, the third changes nothing. QA's
 * REMOVALS must then call that removal superseded (a re-key), not vanished, while the run's own
 * `removed` count includes it, and a no-op third run adds no removal.
 */
import { ingestRuns, sponsorships } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { BillKey } from '../federal/bill-types.js';
import { billSubresourceUrl } from '../federal/congress-gov/congress-gov-urls.js';
import { runBillsStep } from '../federal/steps/bills-step.js';
import { loadRecordedMembers, seedReferenceData } from '../federal/testing/federal-database.js';
import { readFixtureJson } from '../federal/testing/federal-fixtures.js';
import { createFederalHarness, federalOptions } from '../federal/testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { collectQaReport } from './collect-qa-report.js';

const database = useIsolatedTestDatabase();
const PAGE = { offset: 0, limit: 250 };
const HR9535: BillKey = { congress: 119, type: 'hr', number: 9535 };
const COSPONSORS_URL = billSubresourceUrl(HR9535, 'cosponsors', PAGE).href;

/** The recorded `/cosponsors` page of H.R. 9535 without Baird's entry (he is not listed yet). */
async function cosponsorsWithoutBaird(): Promise<() => Response> {
  const page = (await readFixtureJson(billSubresourceUrl(HR9535, 'cosponsors', PAGE))) as {
    readonly cosponsors: readonly { readonly bioguideId: string }[];
    readonly pagination: Readonly<Record<string, unknown>>;
  };
  const cosponsors = page.cosponsors.filter((entry) => entry.bioguideId !== 'B001307');
  const body = JSON.stringify({
    ...page,
    cosponsors,
    pagination: {
      ...page.pagination,
      count: cosponsors.length,
      countIncludingWithdrawnCosponsors: cosponsors.length,
    },
  });
  return () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('QA reads a real cosponsor re-key as superseded', () => {
  it('run 1 undated, run 2 re-keyed (removed 1), run 3 a no-op: REMOVALS says superseded 1, vanished 0', async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, ['B001307']);

    const first = createFederalHarness(database.db, {
      routes: new Map([[COSPONSORS_URL, await cosponsorsWithoutBaird()]]),
    });
    await runBillsStep(first.deps, federalOptions({ only: 'bills' }));
    await database.db
      .update(ingestRuns)
      .set({ watermark: new Date('2026-09-25T00:00:00Z') })
      .where(eq(ingestRuns.scope, 'federal:bills:119'));
    const second = createFederalHarness(database.db);
    const run2 = await runBillsStep(second.deps, federalOptions({ only: 'bills' }));
    expect(run2.counts).toMatchObject({ removed: 1, failed: 0 });

    const third = createFederalHarness(database.db);
    const run3 = await runBillsStep(third.deps, federalOptions({ only: 'bills' }));
    expect(run3.counts).toMatchObject({ removed: 0, restored: 0, inserted: 0, updated: 0 });

    const report = await collectQaReport({
      db: database.db,
      clock: { now: () => Date.parse('2026-09-26T13:00:00Z') },
    });
    expect(report.removals.find((entry) => entry.table === 'sponsorships')).toEqual({
      table: 'sponsorships',
      removed: 1,
      superseded: 1,
      vanished: 0,
    });
    // The run row says removed 1 (the re-key) and QA's run summary carries it: the reason the report
    // splits it at all. The third run's row says 0.
    const rows = await database.db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, 'federal:bills:119'));
    const removedByRun = rows
      .toSorted((left, right) => left.startedAt.getTime() - right.startedAt.getTime())
      .map((row) => (row.counts as Record<string, unknown>)['removed']);
    expect(removedByRun).toContain(1);
    const stored = await database.db
      .select({ sourceKey: sponsorships.sourceKey, removedAt: sponsorships.removedAt })
      .from(sponsorships);
    expect(stored.filter((row) => row.removedAt !== null).map((row) => row.sourceKey)).toEqual([
      'cosponsor:B001307:undated',
    ]);
    // The text report carries the explanation next to the table counts.
    expect(report.tables.find((table) => table.table === 'sponsorships')).toMatchObject({
      removed: 1,
    });
  }, 120_000);
});
