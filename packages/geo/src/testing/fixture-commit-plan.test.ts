import { describe, expect, it } from 'vitest';
import { planFixtureCommit } from './fixture-commit-plan.js';

const TEMPORARY_DIRECTORY = '/tmp/just-us-geocoder-fixtures-abc123';

describe('planFixtureCommit', () => {
  it('copies the recordings when every check passed', () => {
    expect(planFixtureCommit([], TEMPORARY_DIRECTORY)).toEqual({ action: 'copy' });
  });

  it('keeps the temporary directory and names it when a check failed', () => {
    const problems = ['  Statehouse: expected {"outcome":"resolved"}', '  Statehouse: observed {}'];
    const plan = planFixtureCommit(problems, TEMPORARY_DIRECTORY);
    expect(plan.action).toBe('keep-temp');
    if (plan.action === 'keep-temp') {
      expect(plan.message.startsWith(`${problems.join('\n')}\n`)).toBe(true);
      expect(plan.message).toContain(TEMPORARY_DIRECTORY);
      expect(plan.message).toContain('census/fixtures/ was left untouched');
      expect(plan.message.endsWith('\n')).toBe(true);
    }
  });

  it('keeps the temporary directory for a single problem too', () => {
    expect(planFixtureCommit(['  one problem'], TEMPORARY_DIRECTORY).action).toBe('keep-temp');
  });
});
