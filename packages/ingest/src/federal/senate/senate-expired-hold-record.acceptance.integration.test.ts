import { beforeEach, describe, expect, it } from 'vitest';
import { collectQaReport } from '../../qa/collect-qa-report.js';
import type { QaReport } from '../../qa/qa-report.js';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import { detailUrl, type StepHarness, useStepHarness } from './testing/step-harness.js';
import { serveRecorded } from './testing/test-http.js';

/**
 * M1-12 AC10 end to end: the real Senate step writes the expiry, QA keeps it on record across
 * clean runs, and only a run that re-covers the held instant clears it. Vote 244 (24 Sep, Eastern
 * midnight 04:00Z) fails its tally invariant until "fixed upstream".
 */
const SCOPE = 'senate:votes:119-2';
const HOLD_INSTANT = '2026-09-24T04:00:00.000Z';
const EXPIRED_AT = new Date('2026-10-01T04:00:00.001Z');

function tallyBroken(): ReadonlyMap<string, () => Promise<Response>> {
  const detail244 = serveRecorded(new URL(detailUrl(244)));
  return new Map([
    [
      detailUrl(244),
      async (): Promise<Response> => {
        const text = (await (await detail244()).text()).replace(
          '<yeas>49</yeas>',
          '<yeas>48</yeas>',
        );
        return new Response(text, { status: 200, headers: { 'content-type': 'text/xml' } });
      },
    ],
  ]);
}

async function qa(step: StepHarness): Promise<{
  readonly report: QaReport;
  readonly status: string | undefined;
  readonly record: { readonly count: number; readonly oldestAt: string | null } | undefined;
}> {
  const report = await collectQaReport({ db: step.database.db, clock: step.clock() });
  return {
    report,
    status: report.checks.find((entry) => entry.id === 'expired-watermark-holds')?.status,
    record: report.runs.find((entry) => entry.scope === SCOPE)?.unresolvedExpiredHolds,
  };
}

describe('Senate expired holds on record (M1-12 AC10)', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  async function runToExpiry(): Promise<void> {
    await step.run({}, tallyBroken());
    step.clock().setTo(EXPIRED_AT);
    const expired = await step.run({}, tallyBroken());
    expect(expired.outcome.votes.counts).toMatchObject({
      holdsExpired: 1,
      holdsExpiredOldestAt: HOLD_INSTANT,
    });
  }

  it('the step stores the oldest expired instant beside holdsExpired, and QA lists it with its date', async () => {
    await runToExpiry();
    const { status, record, report } = await qa(step);
    expect(status).toBe('warn');
    expect(record).toEqual({ count: 1, oldestAt: HOLD_INSTANT });
    const check = report.checks.find((entry) => entry.id === 'expired-watermark-holds');
    expect(check?.observed).toContain(`${SCOPE}: 1 since 2026-09-24`);
  });

  it('a clean incremental run afterwards does NOT make QA forget it (the M1-08 gap)', async () => {
    await runToExpiry();
    step.clock().setTo(new Date('2026-10-01T05:00:00Z'));
    const quiet = await step.run({}, tallyBroken());
    expect(quiet.outcome.votes.counts).toMatchObject({ failed: 0 });
    expect(quiet.outcome.votes.counts).not.toHaveProperty('holdsExpired');
    // The held vote was not retried: the unchanged menu answers 304 and 244 was never stored.
    expect(quiet.detailRequests).not.toContain(detailUrl(244));
    expect((await step.storedVotes()).map((vote) => vote.rollCallNumber)).not.toContain(244);
    const { status, record } = await qa(step);
    expect(status).toBe('warn');
    expect(record).toEqual({ count: 1, oldestAt: HOLD_INSTANT });
  });

  it('a succeeded run whose retry of the held vote fails again does not clear it; a run that retries and stores it, once upstream is fixed, does', async () => {
    await runToExpiry();
    step.clock().setTo(new Date('2026-10-01T05:00:00Z'));
    // Design §12: only a run that retried the vote and stored it clears the hold. Vote 244 was never
    // stored, so any run that fetches the menu plans it as new whatever its window; while upstream
    // is still broken that retry fails again and the hold stays on record.
    const after = await step.run({ since: new Date('2026-09-26T00:00:00Z') }, tallyBroken());
    expect(after.detailRequests).toContain(detailUrl(244));
    expect(after.outcome.votes.counts).toMatchObject({ failed: 1 });
    expect((await qa(step)).status).toBe('warn');

    step.clock().setTo(new Date('2026-10-01T06:00:00Z'));
    const recovered = await step.run({ since: new Date('2026-09-20T00:00:00Z') });
    expect(recovered.detailRequests).toContain(detailUrl(244));
    expect((await step.storedVotes()).map((vote) => vote.rollCallNumber)).toContain(244);
    const { status, record } = await qa(step);
    expect(status).toBe('pass');
    expect(record).toEqual({ count: 0, oldestAt: null });
  });

  it('a covering run that still fails the vote clears the old record but raises the hold afresh (here: an active hold, no expiry yet)', async () => {
    await runToExpiry();
    step.clock().setTo(new Date('2026-10-01T06:00:00Z'));
    const again = await step.run({ since: new Date('2026-09-20T00:00:00Z') }, tallyBroken());
    expect(again.outcome.votes.counts).toMatchObject({ failed: 1 });
    // The hold from the 24th is older than 7 days: it expires again in this very run, so it is on record again.
    expect(again.outcome.votes.counts).toMatchObject({
      holdsExpired: 1,
      holdsExpiredOldestAt: HOLD_INSTANT,
    });
    const { status, record } = await qa(step);
    expect(status).toBe('warn');
    expect(record).toEqual({ count: 1, oldestAt: HOLD_INSTANT });
  });

  it('the weekly full pass, with upstream fixed, covers it', async () => {
    await runToExpiry();
    step.clock().setTo(new Date('2026-10-04T12:00:00Z'));
    const weekly = await step.run();
    expect(weekly.menuRequests).toEqual([{ url: expect.any(String), ifModifiedSince: null }]);
    expect(weekly.outcome.votes.counts).toMatchObject({ failed: 0 });
    const { status, record } = await qa(step);
    expect(status).toBe('pass');
    expect(record?.count).toBe(0);
  });
});
