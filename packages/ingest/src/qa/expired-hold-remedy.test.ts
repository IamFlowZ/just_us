import { describe, expect, it } from 'vitest';
import { describeExpiredHoldRemedy } from './expired-hold-remedy.js';
import { parseIngestScope } from './parse-ingest-scope.js';

/** The production QA report of 2026-10-02 (design §4.7). */
const GENERATED_AT = new Date('2026-10-02T05:12:55Z');

describe('describeExpiredHoldRemedy', () => {
  it('Senate: --refresh first, --since the day before the report for a vote never stored', () => {
    expect(describeExpiredHoldRemedy(parseIngestScope('senate:votes:119-1'), GENERATED_AT)).toBe(
      'after the fix: just ingest federal --congress 119 --only votes --refresh (a full pass of every Senate session clears the hold); for a vote that was never stored, --since 2026-10-01 also retries it and clears the hold once it loads (an older date re-fetches House roll calls too)',
    );
  });

  it('Senate: --congress follows the scope', () => {
    expect(
      describeExpiredHoldRemedy(parseIngestScope('senate:votes:120-2'), GENERATED_AT),
    ).toContain('just ingest federal --congress 120 --only votes --refresh');
  });

  it('Senate: yesterday is the UTC calendar day, also at the stroke of midnight', () => {
    const atMidnight = new Date('2026-10-02T00:00:00.000Z');
    const justBefore = new Date('2026-10-01T23:59:59.999Z');
    const scope = parseIngestScope('senate:votes:119-2');
    expect(describeExpiredHoldRemedy(scope, atMidnight)).toContain('--since 2026-10-01 ');
    expect(describeExpiredHoldRemedy(scope, justBefore)).toContain('--since 2026-09-30 ');
    // Across a month and a year boundary.
    expect(describeExpiredHoldRemedy(scope, new Date('2027-01-01T03:00:00Z'))).toContain(
      '--since 2026-12-31 ',
    );
  });

  it('federal bills: --since the hold date from the record, or the log line for a legacy row', () => {
    const scope = parseIngestScope('federal:bills:119');
    expect(describeExpiredHoldRemedy(scope, GENERATED_AT, '2026-09-20T04:00:00.000Z')).toBe(
      'after the fix: just ingest federal --congress 119 --only bills --since 2026-09-20 (the hold clears once a run loads the bill)',
    );
    expect(describeExpiredHoldRemedy(scope, GENERATED_AT)).toBe(
      `after the fix: just ingest federal --congress 119 --only bills --since <the hold date in the run's "watermark hold expired" log line> (the hold clears once a run loads the bill)`,
    );
  });

  it('House votes: the next run retries it', () => {
    expect(describeExpiredHoldRemedy(parseIngestScope('federal:votes:119-1'), GENERATED_AT)).toBe(
      'the next run retries it (House lists are walked whole)',
    );
  });

  it('Indiana bills: a full rescan of the session', () => {
    expect(describeExpiredHoldRemedy(parseIngestScope('indiana:bills:2025ss1'), GENERATED_AT)).toBe(
      'after the fix: just ingest indiana --session 2025ss1 --full',
    );
  });

  it('any other scope keeps the generic sentence', () => {
    const generic = 'after the fix, rerun the scope with --since the hold date (or --full)';
    for (const scope of [
      'federal:members:119',
      'federal:identifiers',
      'indiana:sessions',
      'indiana:people',
      'something:else',
    ]) {
      expect(describeExpiredHoldRemedy(parseIngestScope(scope), GENERATED_AT)).toBe(generic);
    }
  });
});
