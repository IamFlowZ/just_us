import { describe, expect, it } from 'vitest';
import { countUpsertOutcomes } from './upsert-outcome.js';

describe('countUpsertOutcomes', () => {
  it('counts each outcome', () => {
    expect(
      countUpsertOutcomes([
        { outcome: 'inserted' },
        { outcome: 'unchanged' },
        { outcome: 'updated' },
        { outcome: 'unchanged' },
      ]),
    ).toEqual({ inserted: 1, updated: 1, unchanged: 2 });
  });

  it('reports zeros for an empty load', () => {
    expect(countUpsertOutcomes([])).toEqual({ inserted: 0, updated: 0, unchanged: 0 });
  });
});
