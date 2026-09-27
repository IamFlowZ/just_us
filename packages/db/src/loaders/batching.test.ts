import { describe, expect, it } from 'vitest';
import { InvalidLoaderArgumentError } from '../errors.js';
import {
  chunkArray,
  computeMaxRowsPerStatement,
  DEFAULT_MAX_ROWS_PER_STATEMENT,
  POSTGRES_MAX_BIND_PARAMETERS,
} from './batching.js';

describe('computeMaxRowsPerStatement', () => {
  it('divides the bind-parameter limit by the column count', () => {
    expect(computeMaxRowsPerStatement(34, 100_000)).toBe(
      Math.floor(POSTGRES_MAX_BIND_PARAMETERS / 34),
    );
  });

  it('caps narrow tables at the default row cap', () => {
    expect(computeMaxRowsPerStatement(3)).toBe(DEFAULT_MAX_ROWS_PER_STATEMENT);
  });

  it('never returns less than one row', () => {
    expect(computeMaxRowsPerStatement(POSTGRES_MAX_BIND_PARAMETERS * 2)).toBe(1);
  });

  it('rejects non-positive or fractional inputs', () => {
    expect(() => computeMaxRowsPerStatement(0)).toThrow(InvalidLoaderArgumentError);
    expect(() => computeMaxRowsPerStatement(1.5)).toThrow(InvalidLoaderArgumentError);
    expect(() => computeMaxRowsPerStatement(5, 0)).toThrow(InvalidLoaderArgumentError);
  });
});

describe('chunkArray', () => {
  it('splits into consecutive chunks and keeps the remainder', () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('returns no chunks for an empty input', () => {
    expect(chunkArray([], 3)).toEqual([]);
  });

  it('returns a single chunk when the input fits', () => {
    expect(chunkArray(['a', 'b'], 10)).toEqual([['a', 'b']]);
  });

  it('rejects a non-positive chunk size', () => {
    expect(() => chunkArray([1], 0)).toThrow(InvalidLoaderArgumentError);
  });
});
