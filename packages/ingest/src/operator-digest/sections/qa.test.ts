import { describe, expect, it } from 'vitest';
import type { QaCheck } from '../../qa/qa-report.js';
import { summarizeQa } from './qa.js';

const ID = '3f2b8c1e-9d4a-4c7b-8e21-5a6d7c8b9f01';
const failedRun = { id: ID, source: 'congress_gov', status: 'failed' } as const;
const failing: QaCheck = {
  id: 'latest-runs-succeeded',
  status: 'fail',
  observed: "1 of 9 scopes' latest runs failed: federal:bills:119 (upstream said zebra)",
  expectation: 'the latest run of every (source, scope) succeeded',
};
const observedOf = (...args: Parameters<typeof summarizeQa>): string | undefined =>
  summarizeQa(...args).checks[0]?.detail?.observed;

describe('summarizeQa', () => {
  it('names a failed run by id, source and status, and drops its error', () => {
    expect(observedOf([failing], [failedRun])).toBe(`run ${ID} congress_gov failed`);
  });

  it('lists five runs, then how many are left', () => {
    const observed = observedOf(
      [failing],
      Array.from({ length: 7 }, () => failedRun),
    );
    expect(observed?.match(/run /g)).toHaveLength(5);
    expect(observed).toMatch(/, and 2 more$/);
  });

  it('never falls back to the error text', () => {
    expect(observedOf([failing], [])).toBe('a latest run failed');
  });

  it('refuses a run id that is not a UUID', () => {
    expect(() =>
      summarizeQa([failing], [{ ...failedRun, id: '1 Nonexistent Fixture Way' }]),
    ).toThrow(TypeError);
  });

  it('gives a passing check no detail', () => {
    expect(summarizeQa([{ ...failing, status: 'pass' }], []).checks[0]?.detail).toBeNull();
  });
});
