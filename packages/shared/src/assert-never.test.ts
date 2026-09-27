import { describe, expect, it } from 'vitest';
import { assertNever } from './assert-never.js';

describe('assertNever', () => {
  it('throws with the serialized unexpected value and context', () => {
    const unexpected = 'senate-committee' as never;
    expect(() => assertNever(unexpected, 'Unknown chamber')).toThrowError(
      'Unknown chamber: "senate-committee"',
    );
  });
});
