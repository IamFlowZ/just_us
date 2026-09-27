import { describe, expect, it } from 'vitest';
import {
  classifyWrittenRow,
  countChildSetOutcomes,
  countUpsertOutcomes,
  LOAD_OUTCOMES,
  UPSERT_OUTCOMES,
} from './upsert-outcome.js';

describe('outcome vocabularies', () => {
  it('lists every load outcome; an incoming row can end in all but removed', () => {
    expect(LOAD_OUTCOMES).toEqual(['inserted', 'updated', 'unchanged', 'restored', 'removed']);
    expect(UPSERT_OUTCOMES).toEqual(['inserted', 'updated', 'unchanged', 'restored']);
  });
});

describe('countUpsertOutcomes', () => {
  it('counts each outcome', () => {
    expect(
      countUpsertOutcomes([
        { outcome: 'inserted' },
        { outcome: 'unchanged' },
        { outcome: 'updated' },
        { outcome: 'unchanged' },
      ]),
    ).toEqual({ inserted: 1, updated: 1, unchanged: 2, restored: 0 });
  });

  it('counts restored rows', () => {
    expect(
      countUpsertOutcomes([
        { outcome: 'restored' },
        { outcome: 'restored' },
        { outcome: 'updated' },
      ]),
    ).toEqual({ inserted: 0, updated: 1, unchanged: 0, restored: 2 });
  });

  it('reports zeros for an empty load', () => {
    expect(countUpsertOutcomes([])).toEqual({ inserted: 0, updated: 0, unchanged: 0, restored: 0 });
  });
});

describe('countChildSetOutcomes', () => {
  it('adds the removed children to the per-row outcomes', () => {
    expect(
      countChildSetOutcomes({
        rows: [{ outcome: 'inserted' }, { outcome: 'restored' }, { outcome: 'unchanged' }],
        removedCount: 3,
      }),
    ).toEqual({ inserted: 1, updated: 0, unchanged: 1, restored: 1, removed: 3 });
  });

  it('reports all five keys as zero for an empty replacement', () => {
    const counts = countChildSetOutcomes({ rows: [], removedCount: 0 });

    expect(counts).toEqual({ inserted: 0, updated: 0, unchanged: 0, restored: 0, removed: 0 });
    expect(Object.keys(counts).toSorted()).toEqual([...LOAD_OUTCOMES].toSorted());
  });
});

describe('classifyWrittenRow', () => {
  it('reads xmax = 0 as inserted', () => {
    expect(classifyWrittenRow({ wasInserted: true, wasRemovedBeforeWrite: false })).toBe(
      'inserted',
    );
  });

  it('reads a written row that was removed before the write as restored', () => {
    expect(classifyWrittenRow({ wasInserted: false, wasRemovedBeforeWrite: true })).toBe(
      'restored',
    );
  });

  it('reads any other written row as updated', () => {
    expect(classifyWrittenRow({ wasInserted: false, wasRemovedBeforeWrite: false })).toBe(
      'updated',
    );
  });
});
