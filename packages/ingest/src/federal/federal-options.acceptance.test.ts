/**
 * Acceptance tests for `parseFederalOptions` (the `ingest federal` CLI contract, design §7),
 * independent of the implementer's own tests. Focuses on boundaries and the "every problem at once"
 * rule that mirrors `EnvValidationError`, rather than re-testing the single-flag cases already well
 * covered elsewhere.
 */
import { describe, expect, it } from 'vitest';
import { EARLIEST_HOUSE_VOTE_CONGRESS } from './calendar.js';
import { HYDRATE_ALL, parseFederalOptions } from './federal-options.js';

const NOW = new Date('2026-09-27T12:00:00Z'); // still the 119th Congress

describe('parseFederalOptions: boundaries', () => {
  it('accepts the earliest congress house-vote covers (117), and the current congress (119)', () => {
    expect(parseFederalOptions({ congress: String(EARLIEST_HOUSE_VOTE_CONGRESS) }, NOW).ok).toBe(
      true,
    );
    expect(parseFederalOptions({ congress: '119' }, NOW).ok).toBe(true);
  });

  it('rejects one congress below the earliest supported, and one above the current', () => {
    const tooOld = parseFederalOptions({ congress: String(EARLIEST_HOUSE_VOTE_CONGRESS - 1) }, NOW);
    const tooNew = parseFederalOptions({ congress: '120' }, NOW);
    expect(tooOld.ok).toBe(false);
    expect(tooNew.ok).toBe(false);
  });

  it('accepts --since exactly equal to now, but rejects one millisecond in the future', () => {
    expect(parseFederalOptions({ since: NOW.toISOString() }, NOW).ok).toBe(true);
    const future = new Date(NOW.getTime() + 1);
    expect(parseFederalOptions({ since: future.toISOString() }, NOW).ok).toBe(false);
  });

  it('rejects a calendar date that does not exist, rather than silently rolling it over', () => {
    const result = parseFederalOptions({ since: '2026-02-30' }, NOW);
    expect(result.ok).toBe(false);
  });

  it('accepts an ISO date-time with a numeric offset, not only "Z"', () => {
    expect(parseFederalOptions({ since: '2026-09-01T00:00:00-05:00' }, NOW).ok).toBe(true);
  });

  it('rejects --hydrate 0 (must be a positive integer, or "all")', () => {
    expect(parseFederalOptions({ hydrate: '0' }, NOW).ok).toBe(false);
  });

  it('maps bare --hydrate (commander’s boolean-flag-with-optional-value true) to the default budget', () => {
    const result = parseFederalOptions({ hydrate: true }, NOW);
    expect(result.ok).toBe(true);
    expect(result.ok ? result.value.hydrationBudget : undefined).toBe(250);
  });

  it('maps --hydrate all to a positive infinity budget', () => {
    const result = parseFederalOptions({ hydrate: HYDRATE_ALL }, NOW);
    expect(result.ok).toBe(true);
    expect(result.ok ? result.value.hydrationBudget : undefined).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('parseFederalOptions: every problem is reported at once, like EnvValidationError', () => {
  it('reports a bad --congress and a future --since together, in one error', () => {
    const result = parseFederalOptions(
      { congress: '999', since: new Date(NOW.getTime() + 86_400_000).toISOString() },
      NOW,
    );
    expect(result.ok).toBe(false);
    const options = result.ok ? [] : result.error.issues.map((issue) => issue.option);
    expect(options).toEqual(expect.arrayContaining(['--congress', '--since']));
    expect(options.length).toBeGreaterThanOrEqual(2);
  });

  it('reports --hydrate needing the bills step together with an unrelated --congress problem', () => {
    const result = parseFederalOptions(
      { congress: 'not-a-number', only: 'members', hydrate: '5' },
      NOW,
    );
    expect(result.ok).toBe(false);
    const options = result.ok ? [] : result.error.issues.map((issue) => issue.option);
    expect(options).toEqual(expect.arrayContaining(['--congress', '--hydrate']));
  });

  it('rejects --only members for a past congress, distinctly from a bad --congress value', () => {
    const result = parseFederalOptions({ congress: '118', only: 'members' }, NOW);
    expect(result.ok).toBe(false);
    const options = result.ok ? [] : result.error.issues.map((issue) => issue.option);
    expect(options).toEqual(['--only']);
  });
});
